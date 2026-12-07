/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as sinon from 'sinon'
import * as vscode from 'vscode'
import assert from 'assert'
import { SearchParams, UriHandler } from '../../shared/vscode/uriHandler'
import { VSCODE_EXTENSION_ID_CONSTANTS } from '../../shared/extensionIds'
import { parseConnectParams, register } from '../../sagemakerunifiedstudio/uriHandlers'
import { amzHeaderParams, assertAmzHeadersInUrl } from '../awsService/sagemaker/uriHandlerTestUtils'

function createConnectUri(params: { [key: string]: string }): vscode.Uri {
    const query = Object.entries(params)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&')
    return vscode.Uri.parse(`vscode://${VSCODE_EXTENSION_ID_CONSTANTS.awstoolkit}/connect/smus?${query}`)
}

describe('SMUS URI Handler', function () {
    let handler: UriHandler
    let deeplinkConnectStub: sinon.SinonStub

    beforeEach(function () {
        handler = new UriHandler()
        deeplinkConnectStub = sinon.stub().resolves()
        sinon.replace(require('../../awsService/sagemaker/commands'), 'deeplinkConnect', deeplinkConnectStub)

        register({
            uriHandler: handler,
        } as any)
    })

    afterEach(function () {
        sinon.restore()
    })

    describe('parseConnectParams', function () {
        const validParams = {
            connection_identifier: 'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space',
            domain: 'd-abc123',
            user_profile: 'test-user',
            session: 'sess-abc123',
            ws_url: 'wss://ssmmessages.us-west-2.amazonaws.com/stream',
            'cell-number': '1',
            token: 'bearer-token-xyz',
        }

        it('successfully parses all required parameters', function () {
            const query = new SearchParams(validParams)
            const result = parseConnectParams(query)

            assert.strictEqual(result.connection_identifier, validParams.connection_identifier)
            assert.strictEqual(result.domain, validParams.domain)
            assert.strictEqual(result.user_profile, validParams.user_profile)
            assert.strictEqual(result.session, validParams.session)
            assert.strictEqual(result.ws_url, validParams.ws_url)
            assert.strictEqual(result['cell-number'], validParams['cell-number'])
            assert.strictEqual(result.token, validParams.token)
        })

        it('throws error when required parameters are missing', function () {
            const requiredParams = [
                'connection_identifier',
                'domain',
                'user_profile',
                'session',
                'ws_url',
                'cell-number',
                'token',
            ] as const

            for (const param of requiredParams) {
                const { [param]: _removed, ...paramsWithoutOne } = validParams
                const query = new SearchParams(paramsWithoutOne)

                assert.throws(
                    () => parseConnectParams(query),
                    new RegExp(`${param}.*must be provided`),
                    `Should throw error for missing ${param}`
                )
            }
        })

        it('handles optional parameters correctly', function () {
            // Test with all optional parameters present
            const paramsWithAllOptional = {
                ...validParams,
                app_type: 'CodeEditor',
                smus_domain_id: 'smus-domain-789',
                smus_domain_account_id: '111222333444',
                smus_project_id: 'project-999',
                smus_domain_region: 'eu-west-1',
            }
            const queryWithOptional = new SearchParams(paramsWithAllOptional)
            const resultWithOptional = parseConnectParams(queryWithOptional)

            assert.strictEqual(resultWithOptional.app_type, 'CodeEditor')
            assert.strictEqual(resultWithOptional.smus_domain_id, 'smus-domain-789')
            assert.strictEqual(resultWithOptional.smus_domain_account_id, '111222333444')
            assert.strictEqual(resultWithOptional.smus_project_id, 'project-999')
            assert.strictEqual(resultWithOptional.smus_domain_region, 'eu-west-1')

            // Test without optional parameters - should return undefined
            const queryWithoutOptional = new SearchParams(validParams)
            const resultWithoutOptional = parseConnectParams(queryWithoutOptional)

            assert.strictEqual(resultWithoutOptional.app_type, undefined)
            assert.strictEqual(resultWithoutOptional.smus_domain_id, undefined)
            assert.strictEqual(resultWithoutOptional.smus_domain_account_id, undefined)
            assert.strictEqual(resultWithoutOptional.smus_project_id, undefined)
            assert.strictEqual(resultWithoutOptional.smus_domain_region, undefined)
        })

        it('parses reconnect_base_url when present and leaves it undefined when absent', function () {
            const reconnectBaseUrl =
                'https://d-abc123xyz789.sagemaker-gamma.us-west-2.on.aws/projects/4m8bqfexample/code-spaces'
            const withParam = parseConnectParams(
                new SearchParams({ ...validParams, reconnect_base_url: reconnectBaseUrl })
            )
            assert.strictEqual(withParam.reconnect_base_url, reconnectBaseUrl)

            const withoutParam = parseConnectParams(new SearchParams(validParams))
            assert.strictEqual(withoutParam.reconnect_base_url, undefined)
        })

        it('recovers session from ws_url when session param is missing', function () {
            const { session: _removed, ...paramsWithoutSession } = validParams
            const paramsWithDataChannel = {
                ...paramsWithoutSession,
                ws_url: 'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/SageMaker-remote-abc123?role=publish_subscribe',
            }
            const query = new SearchParams(paramsWithDataChannel)
            const result = parseConnectParams(query)

            assert.strictEqual(result.session, 'SageMaker-remote-abc123')
        })
    })

    it('properly encodes cell-number with spaces and special characters', async function () {
        const params = {
            connection_identifier: 'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space',
            domain: 'd-abc123',
            user_profile: 'test-user',
            session: 'sess-abc123',
            ws_url: 'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/sess-abc123?role=publish_subscribe',
            'cell-number': 'test/data with spaces',
            token: 'bearer-token-xyz',
        }

        const uri = createConnectUri(params)
        await handler.handleUri(uri)

        assert.ok(deeplinkConnectStub.calledOnce)
        const expectedUrl =
            'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/sess-abc123?role=publish_subscribe&cell-number=test%2Fdata%20with%20spaces'
        assert.deepStrictEqual(deeplinkConnectStub.firstCall.args[3], expectedUrl)
    })

    it('includes AMZ headers in WebSocket URL when provided', async function () {
        const params = {
            connection_identifier: 'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space',
            domain: 'd-abc123',
            user_profile: 'test-user',
            session: 'sess-abc123',
            ws_url: 'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/sess-abc123?role=publish_subscribe',
            'cell-number': 'test123',
            token: 'bearer-token-xyz',
            ...amzHeaderParams,
        }

        const uri = createConnectUri(params)
        await handler.handleUri(uri)

        assert.ok(deeplinkConnectStub.calledOnce)
        assertAmzHeadersInUrl(deeplinkConnectStub.firstCall.args[3], 'test123')
    })

    describe('reconnect_base_url threading', function () {
        const baseParams = {
            connection_identifier: 'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space',
            domain: 'd-abc123',
            user_profile: 'test-user',
            session: 'sess-abc123',
            ws_url: 'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/sess-abc123?role=publish_subscribe',
            'cell-number': '1',
            token: 'bearer-token-xyz',
        }
        // Positional index of `refreshUrl` in the deeplinkConnect signature.
        const refreshUrlArgIndex = 11
        const isSmusArgIndex = 10

        it('passes reconnect_base_url through as the refreshUrl argument', async function () {
            const reconnectBaseUrl =
                'https://d-abc123xyz789.sagemaker-gamma.us-west-2.on.aws/projects/4m8bqfexample/code-spaces'

            await handler.handleUri(createConnectUri({ ...baseParams, reconnect_base_url: reconnectBaseUrl }))

            assert.ok(deeplinkConnectStub.calledOnce)
            assert.strictEqual(deeplinkConnectStub.firstCall.args[isSmusArgIndex], true)
            assert.strictEqual(deeplinkConnectStub.firstCall.args[refreshUrlArgIndex], reconnectBaseUrl)
        })

        it('passes undefined refreshUrl when reconnect_base_url is absent', async function () {
            await handler.handleUri(createConnectUri(baseParams))

            assert.ok(deeplinkConnectStub.calledOnce)
            assert.strictEqual(deeplinkConnectStub.firstCall.args[isSmusArgIndex], true)
            assert.strictEqual(deeplinkConnectStub.firstCall.args[refreshUrlArgIndex], undefined)
        })
    })

    describe('rejects injection payloads', function () {
        const baseParams = {
            connection_identifier: 'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space',
            domain: 'd-abc123',
            user_profile: 'test-user',
            session: 'sess-abc123',
            ws_url: 'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/sess-abc123?role=publish_subscribe',
            'cell-number': '1',
            token: 'bearer-token-xyz',
        }

        for (const payload of ['&calc.exe', '|calc', '"&calc&"', '%COMSPEC%', '^calc', '>out.txt']) {
            it(`rejects connection_identifier containing ${JSON.stringify(payload)}`, async function () {
                const params = { ...baseParams, connection_identifier: `${baseParams.connection_identifier}${payload}` }
                assert.throws(() => parseConnectParams(new SearchParams(params)), /Invalid "connection_identifier"/)

                // Via the URI handler an unencoded `&` splits the parameter, so the payload never reaches
                // deeplinkConnect either way.
                await handler.handleUri(createConnectUri(params))
                if (deeplinkConnectStub.called) {
                    assert.strictEqual(deeplinkConnectStub.firstCall.args[1], baseParams.connection_identifier)
                }
            })
        }

        it('rejects unsafe reconnect_base_url values', function () {
            for (const reconnectBaseUrl of [
                'https://d-abc123xyz789.sagemaker.us-west-2.on.aws/projects/$(calc)',
                'https://d-abc123xyz789.sagemaker.us-west-2.on.aws/projects/`calc`',
                'https://d-abc123xyz789.sagemaker.us-west-2.on.aws/projects/x"; calc; "',
                'https://d-abc123xyz789.sagemaker.us-west-2.on.aws/projects/x?next=https://evil.com',
                'https://attacker.example.com/projects/x',
                'https://d-abc.sagemaker.us-west-2.on.aws.attacker.com/x',
                'http://d-abc123xyz789.sagemaker.us-west-2.on.aws/projects/x',
                'file:///C:/Windows/System32/calc.exe',
            ]) {
                const query = new SearchParams({ ...baseParams, reconnect_base_url: reconnectBaseUrl })
                assert.throws(() => parseConnectParams(query), /Invalid "reconnect_base_url"/, reconnectBaseUrl)
            }
        })

        it('rejects a ws_url that does not point at SSM', function () {
            const query = new SearchParams({ ...baseParams, ws_url: 'wss://attacker.example.com/v1/data-channel/x' })
            assert.throws(() => parseConnectParams(query), /Invalid "ws_url"/)
        })

        it('accepts the DataZone domain id the SMUS console sends as domain', function () {
            // Shape of a console-generated link (IAM-based domain): domain is the DataZone id, not the SageMaker id.
            for (const domain of ['dzd-azssrim1ovavdc', 'dzd_d3hr1nfjbtwui1', 'd-abc123']) {
                const query = new SearchParams({
                    ...baseParams,
                    domain,
                    user_profile: '6e46a23a-c5b3-4c36-8dbb-5c06c45a9ce1',
                    smus_domain_id: 'dzd-azssrim1ovavdc',
                    smus_auth_mode: 'iam',
                    smus_domain_mode: 'iam',
                })
                assert.doesNotThrow(() => parseConnectParams(query), domain)
            }
        })

        it('rejects a domain with shell-special characters', function () {
            for (const domain of ['dzd-abc&calc', 'dzd-abc"', 'dzd-abc/../x', 'dzd-', 'evil.com']) {
                const query = new SearchParams({ ...baseParams, domain })
                assert.throws(() => parseConnectParams(query), /Invalid "domain"/, domain)
            }
        })
    })
})
