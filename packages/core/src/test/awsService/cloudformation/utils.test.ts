/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import {
    assertServerSupportsRuntime,
    canRepairStartFailure,
    clientIdForInitialization,
    startupFailureMessage,
    unsupportedNodeCode,
} from '../../../awsService/cloudformation/utils'
import { ToolkitError } from '../../../shared/errors'
import { TestFolder } from '../../testUtil'
import { nilClientId, telemetryDisabledClientId, testClientId } from '../../../shared/telemetry/util'

describe('CloudFormation startupFailureMessage', function () {
    const cases = [
        ['ManifestFetchFailed', 'Failed to fetch CloudFormation LSP manifest'],
        ['NoCompatibleVersion', 'No compatible CloudFormation LSP version'],
        ['RemoteDownloadFailed', 'Failed to download CloudFormation LSP'],
        ['ExtractionFailed', 'Failed to extract CloudFormation LSP'],
        ['HashIntegrityFailed', 'Downloaded file integrity check failed'],
        ['CfnLspUnsupportedNode', 'CloudFormation language features require a newer version of'],
    ] as const

    for (const [code, expected] of cases) {
        it(`maps ${code} to its user-facing category`, function () {
            const cause = Object.assign(new Error('cause'), { code })
            const wrapped = Object.assign(new Error('wrapper'), { cause })

            assert.ok(startupFailureMessage(wrapped)?.includes(expected))
        })
    }

    it('does not map an unclassified process-start error', function () {
        assert.strictEqual(startupFailureMessage(new Error('boom')), undefined)
    })

    it('maps LspStartFailed (server could not start after a reinstall) to a generic message', function () {
        const err = Object.assign(new Error('start failed'), { code: 'LspStartFailed', cause: new Error('spawn') })
        assert.ok(startupFailureMessage(err)?.includes('failed to start'))
    })

    it('prefers an install cause over the generic start failure', function () {
        const cause = Object.assign(new Error('cause'), { code: 'ExtractionFailed' })
        const err = Object.assign(new Error('start failed'), { code: 'LspStartFailed', cause })
        assert.ok(startupFailureMessage(err)?.includes('Failed to extract CloudFormation LSP'))
    })

    it('ignores unrelated codes such as EACCES in the cause chain', function () {
        const cause = Object.assign(new Error('EACCES'), { code: 'EACCES' })
        assert.strictEqual(startupFailureMessage(Object.assign(new Error('wrapper'), { cause })), undefined)
    })
})

describe('CloudFormation clientIdForInitialization', function () {
    const realClientId = '2f1b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'

    it('forwards a real client id when telemetry is enabled', function () {
        assert.strictEqual(clientIdForInitialization(true, realClientId), realClientId)
    })

    it('withholds the client id when telemetry is disabled', function () {
        assert.strictEqual(clientIdForInitialization(false, realClientId), undefined)
    })

    for (const placeholder of [testClientId, telemetryDisabledClientId, nilClientId]) {
        it(`withholds the placeholder id ${placeholder}`, function () {
            assert.strictEqual(clientIdForInitialization(true, placeholder), undefined)
        })
    }
})

describe('CloudFormation assertServerSupportsRuntime', function () {
    let folder: TestFolder
    let serverPath: string

    beforeEach(async function () {
        folder = await TestFolder.create()
        serverPath = await folder.write('cfn-lsp-server-standalone.js', '')
    })

    async function writeServerPackageJson(fields: object) {
        await folder.write('package.json', JSON.stringify({ name: '@aws/cloudformation-languageserver', ...fields }))
    }

    async function assertUnsupported(nodeVersion: string, required: string) {
        await assert.rejects(assertServerSupportsRuntime(serverPath, nodeVersion), (err: any) => {
            assert.strictEqual(err.code, unsupportedNodeCode)
            assert.ok(err.message.includes(required))
            assert.ok(err.message.includes(nodeVersion))
            return true
        })
    }

    it('rejects a Node.js version older than the server engines.node range', async function () {
        await writeServerPackageJson({ engines: { node: '>=20' } })
        await assertUnsupported('18.15.0', '>=20')
    })

    it('accepts a Node.js version inside the range', async function () {
        await writeServerPackageJson({ engines: { node: '>=20' } })
        await assertServerSupportsRuntime(serverPath, '20.18.0')
    })

    it('handles an || range', async function () {
        await writeServerPackageJson({ engines: { node: '^18.19.0 || >=20' } })
        await assertUnsupported('18.15.0', '^18.19.0 || >=20')
        await assertServerSupportsRuntime(serverPath, '18.20.8')
        await assertServerSupportsRuntime(serverPath, '22.0.0')
    })

    it('accepts a prerelease Node.js version inside the range', async function () {
        await writeServerPackageJson({ engines: { node: '>=20' } })
        await assertServerSupportsRuntime(serverPath, '22.0.0-pre')
    })

    it('accepts a Node.js version newer than the range', async function () {
        await writeServerPackageJson({ engines: { node: '>=20 <23' } })
        await assertServerSupportsRuntime(serverPath, '24.24.0')
    })

    for (const [label, fields] of [
        ['no engines.node', { engines: {} }],
        ['a non-string engines.node', { engines: { node: 20 } }],
        ['a range semver cannot parse', { engines: { node: 'latest' } }],
    ] as const) {
        it(`accepts a server whose package.json has ${label}`, async function () {
            await writeServerPackageJson(fields)
            await assertServerSupportsRuntime(serverPath, '18.15.0')
        })
    }

    it('ignores a package.json of another package', async function () {
        await folder.write('package.json', JSON.stringify({ name: 'other', engines: { node: '>=20' } }))
        await assertServerSupportsRuntime(serverPath, '18.15.0')
    })

    it('ignores a package.json that is not valid JSON', async function () {
        await folder.write('package.json', '{ not json')
        await assertServerSupportsRuntime(serverPath, '18.15.0')
    })

    it('accepts a server without a package.json', async function () {
        await assertServerSupportsRuntime(serverPath, '18.15.0')
    })
})

describe('CloudFormation canRepairStartFailure', function () {
    it('does not repair an unsupported Node.js', function () {
        assert.strictEqual(canRepairStartFailure(new ToolkitError('old', { code: unsupportedNodeCode })), false)
    })

    it('repairs other start failures', function () {
        assert.strictEqual(canRepairStartFailure(new Error('start failed')), true)
        assert.strictEqual(canRepairStartFailure(new ToolkitError('x', { code: 'ExtractionFailed' })), true)
    })
})
