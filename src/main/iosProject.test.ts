import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const root = join(import.meta.dirname, '../..')
const appDir = join(root, 'ios/LotMobile/LotMobile')
const pbx = readFileSync(join(root, 'ios/LotMobile/LotMobile.xcodeproj/project.pbxproj'), 'utf8')
const scheme = readFileSync(join(root, 'ios/LotMobile/LotMobile.xcodeproj/xcshareddata/xcschemes/LotMobile.xcscheme'), 'utf8')
const workflow = readFileSync(join(root, '.github/workflows/verify.yml'), 'utf8')
const packageSwift = readFileSync(join(root, 'ios/LotLogic/Package.swift'), 'utf8')

test('Xcode 工程把现有 Swift 源文件都编进目标，本地包和 URL scheme 也对得上', () => {
  const onDisk = readdirSync(appDir).filter((name) => name.endsWith('.swift')).sort()
  const inProject = [...pbx.matchAll(/path = ([A-Za-z0-9]+\.swift);/g)].map((match) => match[1]).sort()
  assert.deepEqual(inProject, onDisk)
  for (const name of onDisk) {
    assert.match(pbx, new RegExp(`${name.replace('.', '\\.')} in Sources`))
  }
  assert.match(pbx, /relativePath = \.\.\/LotLogic;/)
  assert.match(pbx, /productName = LotLogic;/)
  assert.match(pbx, /packageProductDependencies = \(\s*PD000000000000000000000001 \/\* LotLogic \*\/,/s)
  assert.match(pbx, /IPHONEOS_DEPLOYMENT_TARGET = 17\.0;/)
  assert.match(pbx, /PRODUCT_BUNDLE_IDENTIFIER = local\.lot\.mobile;/)
  assert.match(pbx, /CODE_SIGNING_ALLOWED = NO;/)
  assert.match(pbx, /GENERATE_INFOPLIST_FILE = NO;/)
  assert.match(pbx, /INFOPLIST_FILE = LotMobile\/Info\.plist;/)
  assert.match(pbx, /LastUpgradeCheck = 1500;/)
  assert.match(scheme, /BlueprintName = "LotMobile"/)
  assert.match(scheme, /BuildableName = "Lot\.app"/)
  assert.match(packageSwift, /\.iOS\(\.v17\)/)
  assert.match(packageSwift, /library\(name: "LotLogic"/)
  const sources = readdirSync(join(root, 'ios/LotLogic/Sources/LotLogic')).filter((name) => name.endsWith('.swift'))
  const tests = readdirSync(join(root, 'ios/LotLogic/Tests/LotLogicTests')).filter((name) => name.endsWith('.swift'))
  for (const name of ['PairAdmission.swift', 'PairLink.swift', 'ServerTrust.swift', 'LinkState.swift']) {
    assert.equal(sources.includes(name), true)
  }
  for (const name of ['PairAdmissionTests.swift', 'PairLinkTests.swift', 'ServerTrustTests.swift', 'LinkStateTests.swift']) {
    assert.equal(tests.includes(name), true)
  }
  const plist = JSON.parse(execFileSync('python3', ['-c', `
import json, plistlib
with open(${JSON.stringify(join(appDir, 'Info.plist'))}, 'rb') as f:
    print(json.dumps(plistlib.load(f)))
`], { encoding: 'utf8' })) as { CFBundleURLTypes?: { CFBundleURLSchemes?: string[] }[]; NSAppTransportSecurity?: { NSAllowsLocalNetworking?: boolean } }
  const schemes = plist.CFBundleURLTypes?.flatMap((item) => item.CFBundleURLSchemes ?? []) ?? []
  assert.deepEqual(schemes, ['lot'])
  assert.equal(plist.NSAppTransportSecurity?.NSAllowsLocalNetworking, true)
  assert.match(workflow, /runs-on: macos-26/)
  assert.match(workflow, /swift test/)
  assert.match(workflow, /platform=iOS Simulator,OS=26\.5,name=iPhone 17/)
  assert.match(workflow, /CODE_SIGNING_ALLOWED=NO/)
  assert.doesNotMatch(workflow, /xcode-27|macos-latest/)
})
