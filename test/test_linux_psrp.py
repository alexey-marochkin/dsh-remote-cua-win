"""Локальные проверки с реальным сериализатором pypsrp, без сети и аутентификации."""

import io
import json
import sys
import unittest
from contextlib import ExitStack
from pathlib import Path
from threading import Event
from unittest.mock import Mock, patch

from pypsrp.complex_objects import PSInvocationState
from pypsrp.powershell import PowerShell, RunspacePool

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import linux_psrp as client

CONFIG = dict(mode='status', host='pc.example.invalid', port=5985, auth='Kerberos', useSsl=False,
              pipePrefix='devos-remote-cua', taskName='DevOS-RemoteCua-SessionHost')
TLS = dict(CONFIG, port=5986, useSsl=True, auth='NTLM', username='demo', password='synthetic-secret')
REQUEST = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"name":"Привет 🧪"}}'
REPLY = '{"jsonrpc":"2.0","id":1,"result":{"name":"Ответ 🧪"}}'


class LinuxPsrpTests(unittest.TestCase):
    # Подменяем открытие и закрытие пула, запрещаем HTTP даже при регрессии адаптера.
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch('requests.Session.send', side_effect=AssertionError('Сеть запрещена')))
        stack.enter_context(patch('spnego.client', side_effect=AssertionError('Аутентификация запрещена')))
        self.open = stack.enter_context(patch.object(RunspacePool, 'open', autospec=True,
                                                     side_effect=lambda pool: setattr(pool, 'protocol_version', '2.3')))
        self.close = stack.enter_context(patch.object(RunspacePool, 'close', autospec=True))
        self.out, self.err = io.BytesIO(), io.BytesIO()
        self.stop = Event()

    # Имитируем stdio, в том числе заголовок и запрос в одном чтении.
    def run_client(self, config, *lines):
        return client.main(iter([json.dumps(config), *lines]), self.out, self.err, self.stop)

    # Неподдерживаемые настройки отвергаются до открытия пула.
    def test_refuse_unsafe_config(self):
        for change in [dict(auth='Negotiate'), dict(auth='ntlm'), dict(auth='Basic', useSsl=True),
                       dict(auth='Default'), dict(auth='Credssp'), dict(skipCaCheck=True), dict(skipCnCheck=True),
                       dict(username='demo'), dict(password='pw'), dict(username=' ', password='pw'),
                       dict(username='demo', password=''), dict(useSsl=True, password='pw'), dict(port=True),
                       dict(useSsl='false'), dict(host='host@other'), dict(host='host/path'), dict(taskName='*'),
                       dict(pipePrefix='foo/bar'), dict(script='test'), dict(mode='exec')]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                client.connection_options(dict(CONFIG, **change))
        self.assertEqual(self.run_client(dict(TLS, skipCaCheck=True)), 0)
        self.assertEqual(json.loads(self.out.getvalue())['error'], 'PSRP_FAILED')
        self.open.assert_not_called()

    # Создание requests.Session не инициирует аутентификацию; проверяем и шифрованный HTTP с реквизитами.
    def test_wsman_transport(self):
        http_ram = dict(CONFIG, auth='Negotiate', username='demo', password='synthetic-secret')
        for config in [CONFIG, http_ram, TLS, dict(TLS, auth='Negotiate'), dict(TLS, auth='Kerberos')]:
            options = client.connection_options(config)
            with self.subTest(auth=config['auth'], ssl=config['useSsl']), client.pipeline(options, client.load_scripts()['ps']) as ps:
                transport = ps.runspace_pool.connection.transport
                self.assertEqual(transport.wrap_required, not config['useSsl'])
                self.assertIs(transport.cert_validation, True)
                with transport._build_session() as session:
                    self.assertEqual(session.max_redirects, 0)
                    self.assertEqual(session.auth.auth_provider, config['auth'].lower())
                    self.assertFalse(session.auth.delegate)
                    if not config['useSsl']:
                        self.assertEqual(session.auth.password, config.get('password'))
                        self.assertTrue(session.auth.wrap_required)
                        response = Mock(headers={'Content-Type': 'application/soap+xml'})
                        with self.assertRaises(ValueError):
                            session.hooks['response'][0](response)

    # Скрипт статичен, значения переданы позиционно, результат — одна строка UTF-8.
    def test_status(self):
        response = {'ok': True, 'host': 'Проверка', 'sessionId': 4}
        with patch.object(PowerShell, 'invoke', autospec=True, return_value=[json.dumps(response)]) as invoke:
            self.assertEqual(self.run_client(TLS), 0)
        command = invoke.call_args.args[0].commands[0]
        self.assertIn('{"op":"status"}', command.cmd)
        self.assertNotIn(TLS['password'], command.cmd)
        self.assertEqual([arg.value for arg in command.args], [TLS['pipePrefix'], TLS['taskName']])
        self.assertEqual(json.loads(self.out.getvalue()), response)
        self.assertEqual(self.out.getvalue().count(b'\n'), 1)
        self.assertFalse(self.err.getvalue())
        self.close.assert_called_once()

    # Тексты исключений и реквизиты не попадают в выходные потоки ни в одном режиме.
    def test_private_errors(self):
        with patch.object(RunspacePool, 'open', side_effect=RuntimeError(TLS['password'])):
            self.assertEqual(self.run_client(TLS), 0)
            self.assertEqual(json.loads(self.out.getvalue())['error'], 'PSRP_FAILED')
            self.assertEqual(self.run_client(dict(TLS, mode='tunnel')), 1)
        combined = self.out.getvalue() + self.err.getvalue()
        self.assertNotIn(TLS['password'].encode(), combined)
        self.assertNotIn(b'Traceback', combined)

    # Фрагменты могут разделить символ UTF-8; заголовок не должен поглотить первый запрос.
    def test_fragmented_input(self):
        raw = ('заголовок\r\n' + REQUEST + '\n' + REPLY).encode()
        i = raw.index('🧪'.encode()) + 1
        with patch.object(client.select, 'select', return_value=([1], [], [])), \
             patch.object(client.sys, 'stdin'), patch.object(client.os, 'read', side_effect=[raw[:i], raw[i:], b'']):
            self.assertEqual(list(client.stdin_lines(self.stop)), ['заголовок', REQUEST, REPLY])

    # Настоящий begin_invoke должен отправить первый запрос до чтения второго, без пустых кадров.
    def test_immediate_send(self):
        script = client.load_scripts()['psIn']
        with client.pipeline(client.connection_options(CONFIG), script, 'id', 'pipe') as ps:
            shell = ps.runspace_pool.shell
            shell.command = Mock()
            shell.send = Mock()

            # Проверяем отправку ровно в момент возобновления генератора.
            def lines():
                yield REQUEST
                shell.send.assert_called_once()
                yield REPLY

            ps.begin_invoke(input=client.input_frames(lines(), self.stop, ps))
            self.assertEqual(shell.send.call_count, 3)  # два сообщения и EndOfPipelineInput
            self.assertIn('Привет'.encode(), shell.send.call_args_list[0].args[1])
            self.assertIn('Ответ'.encode(), shell.send.call_args_list[1].args[1])

    # Оба направления связаны только общим connId; READY и реквизиты не уходят в MCP.
    def test_duplex(self):
        frames, commands = [], []
        sent = Event()

        # Заменяем только удалённое исполнение, сохраняя реальные команды и параметры.
        def begin(ps, input=None):
            commands.append(ps.commands[0])
            ps.state = PSInvocationState.RUNNING
            if input is not None:
                frames.extend(input)
                ps.state = PSInvocationState.COMPLETED
                sent.set()

        # Имитируем выдачу ACK и следующего ответа двумя пакетами.
        def poll(ps, timeout):
            if not getattr(ps, 'ready', False):
                ps.ready = True
                ps.output.append(client.READY + '{"ok":true}')
            elif not getattr(ps, 'answered', False):
                self.assertTrue(sent.wait(2))
                ps.answered = True
                ps.output.append(REPLY)

        with patch.object(PowerShell, 'begin_invoke', begin), patch.object(PowerShell, 'poll_invoke', poll):
            self.assertEqual(self.run_client(dict(TLS, mode='tunnel'), REQUEST), 0)
        self.assertEqual(frames, [REQUEST, []])
        self.assertEqual(self.out.getvalue(), (REPLY + '\n').encode())
        self.assertIn('"op":"mcp"', commands[0].cmd)
        self.assertIn('"op":"mcp-stdin"', commands[1].cmd)
        self.assertEqual(commands[0].args[0].value, commands[1].args[0].value)
        self.assertEqual(self.close.call_count, 2)
        self.assertTrue(self.stop.is_set())

    # Не открываем stdin после отказа хоста или преждевременного завершения stdout.
    def test_no_ready(self):
        with patch.object(PowerShell, 'begin_invoke'):
            self.assertEqual(self.run_client(dict(CONFIG, mode='tunnel'), REQUEST), 1)
        self.assertFalse(self.out.getvalue())
        self.open.assert_called_once()
        self.close.assert_called_once()

    # Обрыв удалённого stdout после READY будит молчащий ввод и освобождает оба пула.
    def test_disconnect_while_waiting_for_stdin(self):
        waiting = Event()

        # Оставляем локальную сторону открытой до сигнала остановки.
        def lines():
            yield json.dumps(dict(CONFIG, mode='tunnel'))
            waiting.set()
            if not self.stop.wait(2):
                raise TimeoutError

        # Запускаем фоновую передачу, которая заблокируется до обрыва другого канала.
        def begin(ps, input=None):
            ps.state = PSInvocationState.RUNNING
            if input is not None:
                list(input)

        # Канал выдаёт READY и обрывается при ожидании следующей строки.
        def poll(ps, timeout):
            if not getattr(ps, 'ready', False):
                ps.ready = True
                ps.output.append(client.READY + '{"ok":true}')
            else:
                waiting.wait(2)
                ps.state = PSInvocationState.FAILED

        with patch.object(PowerShell, 'begin_invoke', begin), patch.object(PowerShell, 'poll_invoke', poll):
            self.assertEqual(client.main(lines(), self.out, self.err, self.stop), 1)
        self.assertTrue(waiting.is_set())
        self.assertTrue(self.stop.is_set())
        self.assertEqual(self.close.call_count, 2)
        self.assertFalse(self.out.getvalue())

    # Служебные строки и подмена одного кадра несколькими не проходят через мост.
    def test_jsonl_only(self):
        for line in [client.READY + '{"ok":true}', 'diagnostic', '{"ok":true}', REQUEST + '\n' + REPLY]:
            with self.subTest(line=line), self.assertRaises(ValueError):
                client.mcp_line(line)

    # Отказ аутентификации сигнализирует AUTH_FAILED / код 2 без утечки секрета в stdout или stderr.
    def test_auth_error_signal(self):
        from pypsrp.exceptions import AuthenticationError

        http_ram = dict(CONFIG, auth='Negotiate', username='demo', password='synthetic-secret')
        with patch.object(RunspacePool, 'open', side_effect=AuthenticationError('synthetic-secret rejected')):
            self.assertEqual(self.run_client(http_ram), 0)
            parsed = json.loads(self.out.getvalue())
            self.assertEqual(parsed['ok'], False)
            self.assertEqual(parsed['error'], 'AUTH_FAILED')
            self.assertNotIn('synthetic-secret', json.dumps(parsed))

            self.out, self.err = io.BytesIO(), io.BytesIO()
            self.assertEqual(self.run_client(dict(http_ram, mode='tunnel'), REQUEST), client.AUTH_EXIT_CODE)
            self.assertFalse(self.out.getvalue())
            self.assertNotIn(b'synthetic-secret', self.err.getvalue())


if __name__ == '__main__':
    unittest.main()
