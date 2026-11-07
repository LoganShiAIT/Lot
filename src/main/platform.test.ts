import assert from 'node:assert/strict'
import type { NetworkInterfaceInfo } from 'node:os'
import { test } from 'node:test'
import { interpretPhoneAddress, lanIPv4, pairHostForDisplay, quitWhenLastWindowCloses, remoteBindHost, usesMacAppMenu } from './platform'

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

const iface = (address: string, internal = false): NetworkInterfaceInfo[] => [
  { address, family: 'IPv4', internal, netmask: '', mac: '', cidr: null }
]

test('配对地址在未开局域网时固定为本机', () => {
  assert.equal(pairHostForDisplay(false), '127.0.0.1')
  const ip = lanIPv4({
    lo: iface('127.0.0.1', true),
    en0: iface('10.0.0.8')
  })
  assert.equal(ip, '10.0.0.8')
})

test('展示给手机的地址跳过 docker 和虚拟网卡', () => {
  const ip = lanIPv4({
    docker0: iface('172.17.0.1'),
    'vEthernet (WSL)': iface('172.28.0.1'),
    en0: iface('192.168.1.20')
  })
  assert.equal(ip, '192.168.1.20')
  assert.equal(lanIPv4({ docker0: iface('172.17.0.1') }), null)
})

test('手机地址栏拒绝回环和明文 http，并拆开粘贴进来的 https 地址', () => {
  const loopback = interpretPhoneAddress('127.0.0.1', '47321')
  assert.equal(loopback.ok, false)
  if (!loopback.ok) assert.match(loopback.message, /手机自己/)
  assert.equal(interpretPhoneAddress('localhost', '47321').ok, false)
  assert.equal(interpretPhoneAddress('http://192.168.1.20', '47321').ok, false)
  assert.deepEqual(interpretPhoneAddress('https://192.168.1.20:47321/v1', '47321'), { ok: true, host: '192.168.1.20', port: 47321 })
  assert.deepEqual(interpretPhoneAddress('192.168.1.20', ''), { ok: true, host: '192.168.1.20', port: 47321 })
  assert.equal(interpretPhoneAddress('192.168.1.20:9999', '47321').ok, false)
  assert.equal(interpretPhoneAddress('', '47321').ok, false)
  assert.equal(interpretPhoneAddress('10.0.0.8', '0').ok, false)
})
