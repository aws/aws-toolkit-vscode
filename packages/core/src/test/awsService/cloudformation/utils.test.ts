/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import {
    assertServerSupportsRuntime,
    clientIdForInitialization,
    startupFailureMessage,
    unsupportedNodeCode,
} from '../../../awsService/cloudformation/utils'
import { TestFolder } from '../../testUtil'
import { nilClientId, telemetryDisabledClientId, testClientId } from '../../../shared/telemetry/util'

describe('CloudFormation startupFailureMessage', function () {
    const cases = [
        ['ManifestFetchFailed', 'Failed to fetch CloudFormation LSP manifest'],
        ['NoCompatibleVersion', 'No compatible CloudFormation LSP version'],
        ['RemoteDownloadFailed', 'Failed to download CloudFormation LSP'],
        ['ExtractionFailed', 'Failed to extract CloudFormation LSP'],
        ['HashIntegrityFailed', 'Downloaded file integrity check failed'],
        ['CfnLspUnsupportedNode', 'require a newer version of VS Code'],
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

    it('rejects a Node.js version outside the server engines.node range', async function () {
        await folder.write('package.json', JSON.stringify({ engines: { node: '>=20' } }))

        await assert.rejects(assertServerSupportsRuntime(serverPath, '18.15.0'), (err: any) => {
            assert.strictEqual(err.code, unsupportedNodeCode)
            assert.ok(err.message.includes('>=20'))
            assert.ok(err.message.includes('18.15.0'))
            return true
        })
    })

    it('accepts a Node.js version inside the range', async function () {
        await folder.write('package.json', JSON.stringify({ engines: { node: '>=20' } }))

        await assertServerSupportsRuntime(serverPath, '20.18.0')
    })

    it('accepts a server whose package.json declares no engines.node', async function () {
        await folder.write('package.json', JSON.stringify({ name: 'server' }))

        await assertServerSupportsRuntime(serverPath, '18.15.0')
    })

    it('accepts a server without a package.json', async function () {
        await assertServerSupportsRuntime(serverPath, '18.15.0')
    })
})
