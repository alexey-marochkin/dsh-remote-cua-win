import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTargetConfig, validateLinuxTarget } from '../src/config.mjs';
import { clearRamCredential, openRamCredential } from '../src/linux-credentials.mjs';
import { createLinuxTransport, resolvePython } from '../src/transports/linux.mjs';
import { registerLinuxTools } from '../src/linux-tools.mjs';

const target = resolveTargetConfig({host:'win.example.org', auth:'Kerberos'}, {});
const env = {REMOTE_CUA_PYTHON: process.execPath, DSH_SECRET: 'private-test', HTTPS_PROXY: 'private-test'};

test('Linux: по HTTP разрешены только Kerberos SSO и временная сессия ram, ссылки профиля не раскрываются', () => {
  validateLinuxTarget(target);
  validateLinuxTarget({...target, auth:'Negotiate', credentialPath:'ram'});
  for (const patch of [{credentialPath:'dsh:user'}, {host:'example.org/path'}, {auth:'Basic'}, {auth:'Negotiate'}, {skipCaCheck:true}, {skipCnCheck:true}, {port:0}]) {
    assert.throws(() => validateLinuxTarget({...target,...patch}));
  }
  assert.equal(resolveTargetConfig({credentialPath:'dsh:%SECRET%'},{SECRET:'hidden'}).credentialPath, 'dsh:%SECRET%');
  assert.equal(resolveTargetConfig({credentialPath:'RAM'},{}).credentialPath, 'ram');
  assert.throws(() => resolvePython({REMOTE_CUA_PYTHON:'relative'}));
});

test('Linux: сигнал AUTH_FAILED и код выхода 2 вызывают onAuthFailure без утечки секрета', async () => {
  const cfg = {...target, credentialPath:'ram', auth:'Negotiate', useSsl:false, port:5985};
  let authFailures = 0;
  let exitCode = 2;
  let stdoutLine = JSON.stringify({ok:false,error:'AUTH_FAILED',message:'AUTH_FAILED'});
  const transport = createLinuxTransport(cfg, {
    env,
    getCredential: async () => ({username:'operator',password:'private-test'}),
    onAuthFailure: () => { authFailures++; },
    launch() {
      const p = Object.assign(new EventEmitter(), {stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null});
      setImmediate(() => {
        p.stderr.end('private-test');
        if (stdoutLine) p.stdout.end(stdoutLine); else p.stdout.end();
        p.exitCode = exitCode;
        p.emit('close', exitCode);
      });
      return p;
    },
  });
  const st = await transport.queryStatus();
  assert.equal(st.error, 'AUTH_FAILED');
  assert.doesNotMatch(JSON.stringify(st), /private-test/);
  assert.equal(authFailures, 1);

  stdoutLine = '';
  const child = await transport.spawnMcpTunnel();
  await new Promise(resolve => child.once('close', resolve));
  assert.equal(authFailures, 2);
});

test('Linux: секрет только в первой строке stdin, не в env, аргументах или ошибке', async () => {
  const cfg = {...target, credentialPath:'dsh:demo', auth:'NTLM', useSsl:true, port:5986};
  const frames = [];
  const transport = createLinuxTransport(cfg, { env, getCredential: async () => ({username:'operator',password:'private-test'}),
    launch(...args) {
      assert.doesNotMatch(JSON.stringify(args), /private-test|operator/);
      const p = Object.assign(new EventEmitter(), {stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
      p.stdin.on('data', data => frames.push(JSON.parse(data)));
      setImmediate(() => { p.stderr.end('private-test'); p.stdout.end('invalid'); p.emit('close',1); });
      return p;
    } });
  const result = await transport.queryStatus();
  assert.equal(result.ok, false);
  assert.doesNotMatch(JSON.stringify(result), /private-test/);
  assert.equal(frames.length,1);
  assert.equal(frames[0].password,'private-test');
  assert.equal(frames[0].mode,'status');
  await assert.rejects(createLinuxTransport(cfg,{env}).spawnMcpTunnel(), /DSH/);
});

test('DSH Linux: пять инструментов, изоляция согласия, отзыв и закрытие сессии', async t => {
  const dir = mkdtempSync(join(tmpdir(),'dsh-linux-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const tools = new Map(), events = new Map();
  let outcome = 'rejected';
  const ctx = {tools:{register:x=>tools.set(x.rawName,x)}, get:()=>({request:async()=>outcome}),
    on:(key,handler)=>events.set(key,handler),effect:fn=>t.after(fn())};
  registerLinuxTools(ctx, {...target,policyPath:join(dir,'policy.json'),auditLogPath:join(dir,'audit.log')}, (_,x)=>x,
    {transport:{queryStatus:async()=>({ok:true})}});
  assert.equal(tools.size,5);
  const agent = {}, other = {};
  const access = (action, who=agent)=>tools.get('remote_cua_access').call({action,appName:'Editor'},{agent:who});
  const allowed = async who => JSON.parse((await tools.get('remote_cua_status').call({},{agent:who})).content[0].text).consentPolicy.sessionAllowed;
  await assert.rejects(access('allow_session'), /не подтверждён/);
  outcome = 'allowed-once';
  await access('allow_session');
  assert.equal((await allowed(agent)).length,1);
  assert.deepEqual(await allowed(other),[]);
  await access('revoke');
  assert.deepEqual(await allowed(agent),[]);
  await access('allow_session');
  events.get('agent/disposed')({agent});
  assert.deepEqual(await allowed(agent),[]);
});

test('DSH Linux (ram): истечение или завершение ОЗУ-сессии мгновенно закрывает активный туннель и сеанс агента', async t => {
  const dir = mkdtempSync(join(tmpdir(),'dsh-linux-ram-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const ramTarget = {...target, serverName:'ram_srv', auth:'Negotiate', credentialPath:'ram', policyPath:join(dir,'policy.json'), auditLogPath:join(dir,'audit.log')};
  const tools = new Map();
  const ctx = {tools:{register:x=>tools.set(x.rawName,x)}, get:()=>({request:async()=>'allowed-once'}),
    on:()=>{}, effect:fn=>t.after(fn())};
  let tunnelStdin = null;
  registerLinuxTools(ctx, ramTarget, (_,x)=>x, {
    transport: {
      queryStatus: async () => ({ok:true}),
      spawnMcpTunnel: async () => {
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        tunnelStdin = stdin;
        stdin.on('data', chunk => {
          for (const line of String(chunk).trim().split('\n')) {
            const msg = JSON.parse(line);
            if (msg.method === 'initialize') {
              stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:'2025-06-18',capabilities:{},serverInfo:{name:'mock',version:'1'}}})+'\n');
            } else if (msg.method === 'tools/call') {
              stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:'ref-ok'}]}})+'\n');
            }
          }
        });
        return Object.assign(new EventEmitter(), {stdin,stdout,stderr:new PassThrough(),exitCode:null,signalCode:null,kill:()=>{}});
      },
    },
  });
  openRamCredential(ramTarget, {userName:'operator',password:'secret-val',ttlMinutes:30});
  try {
    const agent = {};
    await tools.get('remote_cua_access').call({action:'allow_session',appName:'App1'},{agent});
    const refRes = await tools.get('cua_get_api_reference').call({},{agent});
    assert.equal(refRes.content[0].text, 'ref-ok');
    assert.equal(tunnelStdin.writableEnded, false);

    clearRamCredential('ram_srv', 'expired');
    assert.equal(tunnelStdin.writableEnded, true);
    const allowedAfter = JSON.parse((await tools.get('remote_cua_status').call({},{agent})).content[0].text).consentPolicy.sessionAllowed;
    assert.deepEqual(allowedAfter, []);
  } finally {
    clearRamCredential('ram_srv', 'manual');
  }
});
