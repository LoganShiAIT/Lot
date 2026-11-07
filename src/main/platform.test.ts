import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lanIPv4, pairHostForDisplay, quitWhenLastWindowCloses, remoteBindHost, usesMacAppMenu } from './platform'

test('远程监听默认只绑定回环，局域网要显式打开', () => {
  assert.equal(remoteBindHost(false), '127.0.0.1')
  assert.equal(remoteBindHost(true), '0.0.0.0')
})

test('Mac 与 Windows 关窗都不退出', () => {
  assert.equal(quitWhenLastWindowCloses('darwin'), false)
  assert.equal(quitWhenLastWindowCloses('win32'), false)
  assert.equal(quitWhenLastWindowCloses('linux'), false)
  assert.equal(usesMacAppMenu('darwin'), true)
  assert.equal(usesMacAppMenu('win32'), false)
})

test('配对地址在未开局域网时固定为本机', () => {
  assert.equal(pairHostForDisplay(false), '127.0.0.1')
  const ip = lanIPv4({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '', mac: '', cidr: null }],
    en0: [{ address: '10.0.0.8', family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null }]
  })
  assert.equal(ip, '10.0.0.8')
})
