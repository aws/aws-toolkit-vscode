/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import sinon from 'sinon'
import { LanguageClient } from 'vscode-languageclient/node'
import { StartupQuietLanguageClient } from '../../../shared/lsp/startupQuietLanguageClient'

describe('StartupQuietLanguageClient', function () {
    let sandbox: sinon.SinonSandbox
    let errorStub: sinon.SinonStub
    let client: StartupQuietLanguageClient

    beforeEach(function () {
        sandbox = sinon.createSandbox()
        errorStub = sandbox.stub(LanguageClient.prototype, 'error')
        client = new StartupQuietLanguageClient('test-lsp', 'Test LSP', { command: 'node' }, {})
    })

    afterEach(function () {
        sandbox.restore()
    })

    it('logs without a notification while start() runs', async function () {
        sandbox.stub(LanguageClient.prototype, 'start').callsFake(async function (this: LanguageClient) {
            this.error("couldn't create connection to server.", 'details', 'force')
        })

        await client.start()

        assert.ok(errorStub.calledOnceWithExactly("couldn't create connection to server.", 'details', false))
    })

    it('shows notifications as requested after start() resolves', async function () {
        sandbox.stub(LanguageClient.prototype, 'start').resolves()
        await client.start()

        client.error('request failed', undefined, 'force')
        client.error('logged only', undefined, false)

        assert.deepStrictEqual(errorStub.args, [
            ['request failed', undefined, 'force'],
            ['logged only', undefined, false],
        ])
    })

    it('shows notifications as requested after start() rejects', async function () {
        sandbox.stub(LanguageClient.prototype, 'start').rejects(new Error('start failed'))
        await assert.rejects(client.start(), /start failed/)

        client.error('connection is erroring')

        assert.ok(errorStub.calledOnceWithExactly('connection is erroring', undefined, true))
    })
})
