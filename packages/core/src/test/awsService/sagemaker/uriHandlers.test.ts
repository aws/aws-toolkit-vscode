/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as sinon from 'sinon'
import * as vscode from 'vscode'
import assert from 'assert'
import { SearchParams, UriHandler } from '../../../shared/vscode/uriHandler'
import { VSCODE_EXTENSION_ID_CONSTANTS } from '../../../shared/extensionIds'
import { parseConnectParams, parseHyperpodConnectParams, register } from '../../../awsService/sagemaker/uriHandlers'
import { amzHeaderParams, assertAmzHeadersInUrl } from './uriHandlerTestUtils'

const spaceArn = 'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space'
const wsUrl = 'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/sess-xyz?role=publish_subscribe'

function createConnectUri(params: { [key: string]: string }): vscode.Uri {
    const query = Object.entries(params)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&')
    return vscode.Uri.parse(`vscode://${VSCODE_EXTENSION_ID_CONSTANTS.awstoolkit}/connect/sagemaker?${query}`)
}

describe('SageMaker URI handler', function () {
    let handler: UriHandler
    let deeplinkConnectStub: sinon.SinonStub

    beforeEach(function () {
        handler = new UriHandler()
        deeplinkConnectStub = sinon.stub().resolves()
        sinon.replace(require('../../../awsService/sagemaker/commands'), 'deeplinkConnect', deeplinkConnectStub)

        register({
            uriHandler: handler,
        } as any)
    })

    afterEach(function () {
        sinon.restore()
    })

    it('calls deeplinkConnect with all expected params', async function () {
        const params = {
            connection_identifier: spaceArn,
            domain: 'd-abc123',
            user_profile: 'me',
            session: 'sess-xyz',
            ws_url: wsUrl,
            'cell-number': '4',
            token: 'my-token',
            app_type: 'JupyterLab',
        }

        const uri = createConnectUri(params)
        await handler.handleUri(uri)

        assert.ok(deeplinkConnectStub.calledOnce)
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[1], spaceArn)
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[2], 'sess-xyz')
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[3], `${wsUrl}&cell-number=4`)
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[4], 'my-token')
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[5], 'd-abc123')
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[6], 'JupyterLab')
    })

    it('calls deeplinkConnect with undefined app_type when not provided', async function () {
        const params = {
            connection_identifier: spaceArn,
            domain: 'd-abc123',
            user_profile: 'me',
            session: 'sess-xyz',
            ws_url: wsUrl,
            'cell-number': '4',
            token: 'my-token',
        }

        const uri = createConnectUri(params)
        await handler.handleUri(uri)

        assert.ok(deeplinkConnectStub.calledOnce)
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[6], undefined)
    })

    it('properly encodes cell-number with spaces and special characters', async function () {
        const params = {
            connection_identifier: spaceArn,
            domain: 'd-abc123',
            user_profile: 'me',
            session: 'sess-xyz',
            ws_url: wsUrl,
            'cell-number': 'test/data with spaces',
            token: 'my-token',
        }

        const uri = createConnectUri(params)
        await handler.handleUri(uri)

        assert.ok(deeplinkConnectStub.calledOnce)
        // Verify cell-number is properly encoded
        const expectedUrl = `${wsUrl}&cell-number=test%2Fdata%20with%20spaces`
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[3], expectedUrl)
    })

    it('includes AMZ headers in WebSocket URL when provided', async function () {
        const params = {
            connection_identifier: spaceArn,
            domain: 'd-abc123',
            user_profile: 'me',
            session: 'sess-xyz',
            ws_url: wsUrl,
            'cell-number': 'test123',
            token: 'my-token',
            ...amzHeaderParams,
        }

        const uri = createConnectUri(params)
        await handler.handleUri(uri)

        assert.ok(deeplinkConnectStub.calledOnce)
        assertAmzHeadersInUrl(deeplinkConnectStub.firstCall.args[3], 'test123')
    })

    it('works without AMZ headers', async function () {
        const params = {
            connection_identifier: spaceArn,
            domain: 'd-abc123',
            user_profile: 'me',
            session: 'sess-xyz',
            ws_url: wsUrl,
            'cell-number': 'simple',
            token: 'my-token',
        }

        const uri = createConnectUri(params)
        await handler.handleUri(uri)

        assert.ok(deeplinkConnectStub.calledOnce)
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[3], `${wsUrl}&cell-number=simple`)
    })

    describe('rejects injection payloads', function () {
        const validParams = {
            connection_identifier: spaceArn,
            domain: 'd-abc123',
            user_profile: 'me',
            session: 'sess-xyz',
            ws_url: wsUrl,
            'cell-number': '4',
            token: 'my-token',
        }
        // Characters that cmd.exe / PowerShell interpret (ProxyCommand `%n` expansion, open() on Windows).
        const payloads = [
            '&calc.exe',
            '|calc',
            '"&calc&"',
            '%COMSPEC%',
            '^calc',
            '>out.txt',
            '<in',
            '$(calc)',
            '`calc`',
        ]

        it('accepts valid parameters', function () {
            assert.doesNotThrow(() => parseConnectParams(new SearchParams(validParams)))
        })

        for (const payload of payloads) {
            it(`rejects connection_identifier containing ${JSON.stringify(payload)}`, function () {
                const query = new SearchParams({ ...validParams, connection_identifier: `${spaceArn}${payload}` })
                assert.throws(() => parseConnectParams(query), /Invalid "connection_identifier"/)
            })
        }

        it('rejects a connection_identifier that is not a space ARN', function () {
            for (const id of ['abc123', 'arn:aws:sagemaker:us-west-2:123456789012:app/d-abc123/my-space', '']) {
                const query = new SearchParams({ ...validParams, connection_identifier: id })
                assert.throws(() => parseConnectParams(query))
            }
        })

        it('does not trigger a connection for a malicious connection_identifier', async function () {
            await handler.handleUri(
                createConnectUri({ ...validParams, connection_identifier: `${spaceArn}"&calc.exe&"` })
            )
            assert.ok(deeplinkConnectStub.notCalled)
        })

        it('rejects a domain that would be injected into the reconnect URL', function () {
            // A DataZone id is only accepted on /connect/smus; SageMaker AI builds its refresh URL from domain.
            for (const domain of ['d-abc123/$(calc)', 'evil.com', 'd-abc"', '', 'dzd-abc123']) {
                const query = new SearchParams({ ...validParams, domain })
                assert.throws(() => parseConnectParams(query), /Invalid "domain"/)
            }
        })

        it('rejects a ws_url that does not point at SSM', function () {
            for (const ws of [
                'wss://attacker.example.com/v1/data-channel/x',
                'wss://ssmmessages.us-west-2.amazonaws.com.attacker.com/x',
                'https://ssmmessages.us-west-2.amazonaws.com/x',
                'wss://user@ssmmessages.us-west-2.amazonaws.com/x',
                'wss://ssmmessages.us-west-2.amazonaws.com:8443/x',
                'wss://ssmmessages.us-west-2.amazonaws.com/x"&calc',
            ]) {
                const query = new SearchParams({ ...validParams, ws_url: ws })
                assert.throws(() => parseConnectParams(query), /Invalid "ws_url"/, ws)
            }
        })

        it('rejects session, token, user_profile and app_type with special characters', function () {
            for (const [key, value] of [
                ['session', 'sess"&calc'],
                ['token', 'tok" calc'],
                ['user_profile', 'me&calc'],
                ['app_type', 'JupyterLab/../x'],
            ]) {
                const query = new SearchParams({ ...validParams, [key]: value })
                assert.throws(
                    () => parseConnectParams(query),
                    (e: Error) => e.message === `Invalid "${key}" parameter`
                )
            }
        })
    })

    describe('parseHyperpodConnectParams', function () {
        const validParams = {
            sessionId: 'sess-xyz',
            streamUrl: wsUrl,
            sessionToken: 'my-token',
            'cell-number': '4',
            workspaceName: 'my-workspace',
            namespace: 'default',
            eksClusterArn: 'arn:aws:eks:us-west-2:123456789012:cluster/my-cluster',
            refreshUrl: 'https://studio-d-abc123.studio.us-west-2.sagemaker.aws/hyperPod/clusters/c1/ws1',
        }

        it('accepts valid parameters', function () {
            assert.doesNotThrow(() => parseHyperpodConnectParams(new SearchParams(validParams)))
        })

        it('rejects refreshUrl with shell-special characters, query, or a non-SageMaker host', function () {
            for (const refreshUrl of [
                'https://studio.us-east-1.sagemaker.aws/$(calc)',
                'https://studio.us-east-1.sagemaker.aws/`calc`',
                'https://studio.us-east-1.sagemaker.aws/x"; calc; "',
                'https://studio.us-east-1.sagemaker.aws/x?a=b',
                'https://studio.us-east-1.sagemaker.aws/x#frag',
                'https://evil.sagemaker.aws.attacker.com/x',
                'http://evil.com/x',
            ]) {
                const query = new SearchParams({ ...validParams, refreshUrl })
                assert.throws(() => parseHyperpodConnectParams(query), /Invalid "refreshUrl"/, refreshUrl)
            }
        })

        it('rejects workspaceName, namespace, eksClusterArn and streamUrl injection', function () {
            for (const [key, value] of [
                ['workspaceName', 'ws&calc'],
                ['namespace', 'ns|calc'],
                ['eksClusterArn', 'arn:aws:eks:us-west-2:123456789012:cluster/c&calc'],
                ['streamUrl', 'wss://attacker.example.com/x'],
                ['sessionId', 'id"x'],
                ['sessionToken', 'tok$(calc)'],
            ]) {
                const query = new SearchParams({ ...validParams, [key]: value })
                assert.throws(
                    () => parseHyperpodConnectParams(query),
                    (e: Error) => e.message === `Invalid "${key}" parameter`
                )
            }
        })
    })

    describe('HyperPod workspace connection', function () {
        function createHyperPodUri(params: { [key: string]: string }): vscode.Uri {
            const query = Object.entries(params)
                .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
                .join('&')
            return vscode.Uri.parse(`vscode://${VSCODE_EXTENSION_ID_CONSTANTS.awstoolkit}/connect/workspace?${query}`)
        }

        it('calls deeplinkConnect with eksClusterArn for HyperPod connections', async function () {
            const params = {
                sessionId: 'session-123',
                streamUrl: 'wss://example.com/stream',
                sessionToken: 'token-xyz',
                'cell-number': '5',
                workspaceName: 'my-workspace',
                namespace: 'default',
                eksClusterArn: 'arn:aws:eks:us-east-2:123456789012:cluster/eks-cluster',
            }

            const uri = createHyperPodUri(params)
            await handler.handleUri(uri)

            assert.ok(deeplinkConnectStub.calledOnce)
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[1], '')
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[2], 'session-123')
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[3], 'wss://example.com/stream&cell-number=5')
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[4], 'token-xyz')
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[5], '')
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[6], undefined)
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[7], 'my-workspace')
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[8], 'default')
            assert.deepStrictEqual(
                deeplinkConnectStub.firstCall.args[9],
                'arn:aws:eks:us-east-2:123456789012:cluster/eks-cluster'
            )
        })

        it('calls deeplinkConnect with undefined optional params when not provided', async function () {
            const params = {
                sessionId: 'session-123',
                streamUrl: 'wss://example.com/stream',
                sessionToken: 'token-xyz',
                'cell-number': '5',
            }

            const uri = createHyperPodUri(params)
            await handler.handleUri(uri)

            assert.ok(deeplinkConnectStub.calledOnce)
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[7], undefined)
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[8], undefined)
            assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[9], undefined)
        })

        it('throws error when required params are missing', async function () {
            const params = {
                sessionId: 'session-123',
                // Missing streamUrl, sessionToken, cell-number
            }

            const uri = createHyperPodUri(params)
            await assert.rejects(handler.handleUri(uri))
        })
    })
})
