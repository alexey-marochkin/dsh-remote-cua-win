"""Адаптер Linux stdio → PSRP для существующего RemoteCuaSessionHost."""

import ipaddress
import json
import logging
import os
import re
import select
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Event

READY = '__REMOTE_CUA_TUNNEL_READY__ '
FIELDS = {'mode', 'host', 'port', 'useSsl', 'auth', 'pipePrefix', 'taskName'}
ERROR = 'PSRP_FAILED: проверьте настройки WinRM, зависимости и доступ к CUA Host.'
AUTH_ERROR = 'AUTH_FAILED: сервер отклонил учётные данные WinRM.'
AUTH_EXIT_CODE = 2


# Отделяем имена и реквизиты от кода; запрещаем подмену URL и ослабление защиты.
def connection_options(config):
    if not FIELDS <= config.keys() <= FIELDS | {'username', 'password'}:
        raise ValueError
    if config['mode'] not in ('status', 'tunnel'):
        raise ValueError
    host, port, tls = config['host'], config['port'], config['useSsl']
    if ':' in host and '%' not in host:
        if host.startswith('[') and host.endswith(']'):
            host = host[1:-1]
        host = str(ipaddress.IPv6Address(host))
    elif not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,252}', host):
        raise ValueError
    if type(port) is not int or not 1 <= port <= 65535 or type(tls) is not bool:
        raise ValueError
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,48}', config['pipePrefix']):
        raise ValueError
    if not re.fullmatch(r'[\w. -]{1,255}', config['taskName']) or not config['taskName'].strip():
        raise ValueError
    auth = config['auth'].lower()
    if auth not in ('kerberos', 'ntlm', 'negotiate'):
        raise ValueError
    username, password = config.get('username'), config.get('password')
    if 'username' in config or 'password' in config:
        if not isinstance(username, str) or not username.strip():
            raise ValueError
        if not isinstance(password, str) or not password:
            raise ValueError
    elif auth != 'kerberos':
        raise ValueError
    return dict(server=host, port=port, ssl=tls, auth=auth, username=username, password=password,
                cert_validation=True, encryption='auto' if tls else 'always', no_proxy=True,
                connection_timeout=15, operation_timeout=20, read_timeout=30)


# В поставке один источник трёх удалённых блоков. При смене контракта отказываем до подключения.
def load_scripts():
    source = Path(__file__).with_name('winrm-pipe-tunnel.ps1').read_text(encoding='utf-8-sig')
    matches = re.findall(r"(?ms)^\s*\[void\]\$(ps|psOut|psIn)\.AddScript\(@'\n(.*?)\n'@\)\.AddArgument\(", source)
    scripts = dict(matches)
    expected = {'ps': 'PipePrefix TaskName', 'psOut': 'ConnId PipePrefix TaskName', 'psIn': 'ConnId PipePrefix'}
    if len(matches) != len(expected):
        raise ValueError
    for key, names in expected.items():
        params = ', '.join('[string]$' + name for name in names.split())
        if not scripts[key].startswith(f'param({params})\n'):
            raise ValueError
    return scripts


# Каждый поток владеет своим контекстом HTTP-аутентификации, шифрования и сериализации PSRP.
@contextmanager
def pipeline(options, script, *args):
    from pypsrp.powershell import PowerShell, RunspacePool
    from pypsrp.wsman import WSMan

    with WSMan(**options) as ws:
        # У pypsrp 0.10.0 нет публичной опции запрета редиректов. Запрещаем их и при пересоздании сессии.
        build_session = ws.transport._build_session

        # В HTTP-режиме не принимаем от сервера открытый SOAP вместо защищённого ответа.
        def verify_response(response, **kwargs):
            if not options['ssl'] and response.request.body and response.content:
                content_type = response.headers.get('Content-Type', '')
                if not content_type.startswith(('multipart/encrypted;', 'multipart/x-multi-encrypted;')):
                    raise ValueError

        # Не допускаем переход на другой узел или с HTTPS на HTTP.
        def restricted_session():
            session = build_session()
            session.max_redirects = 0
            session.hooks['response'].append(verify_response)
            return session

        ws.transport._build_session = restricted_session
        with RunspacePool(ws) as pool:
            ps = PowerShell(pool).add_script(script)
            for arg in args:
                ps.add_argument(arg)
            yield ps


# Не допускаем служебных строк, многострочных ответов и сообщений вне JSON-RPC.
def mcp_line(line):
    if '\n' in line or '\r' in line or json.loads(line).get('jsonrpc') != '2.0':
        raise ValueError
    return line


# На Linux select даёт закрыть второй канал даже при молчащем stdin. Остаток после заголовка сохраняется.
def stdin_lines(stop):
    pending = bytearray()
    while not stop.is_set():
        if not select.select([sys.stdin], [], [], 0.25)[0]:
            yield None
            continue
        chunk = os.read(sys.stdin.fileno(), 65536)
        if not chunk:
            if pending:
                yield pending.decode('utf-8')
            return
        parts = chunk.split(b'\n')
        pending.extend(parts[0])
        if len(parts) > 1:
            yield pending.decode('utf-8').removesuffix('\r')
            for line in parts[1:-1]:
                yield line.decode('utf-8').removesuffix('\r')
            pending = bytearray(parts[-1])


# begin_invoke читает один элемент вперёд. Пустая последовательность отправляет ноль объектов,
# поэтому каждый запрос уходит сразу, без ожидания следующей строки MCP.
def input_frames(lines, stop, ps):
    from pypsrp.complex_objects import PSInvocationState

    check_at = time.monotonic() + 2
    for line in lines:
        if stop.is_set():
            return
        if line is None:
            if time.monotonic() >= check_at:
                ps.poll_invoke(timeout=1)
                if ps.state != PSInvocationState.RUNNING or ps.streams.error:
                    raise RuntimeError
                check_at = time.monotonic() + 30
            continue
        if line.strip():
            yield mcp_line(line)
            yield []


# EOF завершает входной конвейер; ошибки канала не попадают в stdout или traceback.
def send_input(options, script, conn_id, prefix, lines, stop):
    from pypsrp.complex_objects import PSInvocationState

    with pipeline(options, script, conn_id, prefix) as ps:
        ps.begin_invoke(input=input_frames(lines, stop, ps))
        deadline = time.monotonic() + 5
        while ps.state == PSInvocationState.RUNNING and not stop.is_set() and time.monotonic() < deadline:
            ps.poll_invoke(timeout=1)
        if not stop.is_set() and (ps.state != PSInvocationState.COMPLETED or ps.had_errors or ps.streams.error):
            raise RuntimeError


# Передаём ответы и запросы согласия по мере поступления, не удерживая историю снимков экрана.
def tunnel(options, scripts, prefix, task, lines, output, stop):
    from pypsrp.complex_objects import PSInvocationState

    conn_id = uuid.uuid4().hex
    with pipeline(options, scripts['psOut'], conn_id, prefix, task) as ps, ThreadPoolExecutor(1) as executor:
        ps.begin_invoke()
        deadline = time.monotonic() + 25
        writer = None
        draining = False
        try:
            while ps.state == PSInvocationState.RUNNING:
                ps.poll_invoke(timeout=1)
                if ps.had_errors or ps.streams.error:
                    raise RuntimeError
                for line in ps.output:
                    if writer is None:
                        if not line.startswith(READY) or json.loads(line[len(READY):]).get('ok') is not True:
                            raise RuntimeError
                        writer = executor.submit(send_input, options, scripts['psIn'], conn_id, prefix, lines, stop)
                    else:
                        output.write((mcp_line(line) + '\n').encode('utf-8'))
                        output.flush()
                received = bool(ps.output)
                ps.output.clear()
                if ps.state not in (PSInvocationState.RUNNING, PSInvocationState.COMPLETED):
                    raise RuntimeError
                if writer is not None and writer.done():
                    writer.result()
                    # EOF stdin может опередить последний пакет stdout. Дочитываем до паузы или конца.
                    if draining and (not received or time.monotonic() >= deadline):
                        return
                    if not draining:
                        draining = True
                        deadline = time.monotonic() + 3
                if writer is None and time.monotonic() >= deadline:
                    raise TimeoutError
            if not draining or ps.state != PSInvocationState.COMPLETED:
                raise RuntimeError
        finally:
            stop.set()


# Заголовок с реквизитами потребляется один раз и никогда не передаётся в Named Pipe.
def main(lines, output, errors, stop):
    status = False
    try:
        config = json.loads(next(line for line in lines if line is not None))
        status = config.get('mode') == 'status'
        options = connection_options(config)
        scripts = load_scripts()
        prefix, task = config['pipePrefix'], config['taskName']
        if not status:
            tunnel(options, scripts, prefix, task, lines, output, stop)
            return 0
        with pipeline(options, scripts['ps'], prefix, task) as ps:
            result, = ps.invoke()
            response = json.loads(result)
            if ps.had_errors or ps.streams.error or type(response.get('ok')) is not bool:
                raise RuntimeError
    except BrokenPipeError:
        # Не заставляем Python повторно сбрасывать сломанный stdout при завершении.
        raise
    except Exception as exc:
        from pypsrp.exceptions import AuthenticationError

        is_auth = isinstance(exc, AuthenticationError)
        msg = AUTH_ERROR if is_auth else ERROR
        if not status:
            errors.write((msg + '\n').encode('utf-8'))
            return AUTH_EXIT_CODE if is_auth else 1
        response = {'ok': False, 'error': 'AUTH_FAILED' if is_auth else 'PSRP_FAILED', 'message': msg}
    output.write((json.dumps(response, ensure_ascii=False) + '\n').encode('utf-8'))
    output.flush()
    return 0


if __name__ == '__main__':
    logging.disable(logging.CRITICAL)
    stopped = Event()
    try:
        sys.exit(main(stdin_lines(stopped), sys.stdout.buffer, sys.stderr.buffer, stopped))
    except (KeyboardInterrupt, Exception):
        os._exit(1)
