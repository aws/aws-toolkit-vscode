/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import * as sinon from 'sinon'
import * as vscode from 'vscode'
import * as editLambda from '../../lambda/commands/editLambda'
import { VSCODE_EXTENSION_ID_CONSTANTS } from '../../shared/extensionIds'
import { SearchParams } from '../../shared/vscode/uriHandler'
import { handleLambdaUriError, parseOpenParams } from '../../lambda/uriHandlers'
import { globals } from '../../shared'
import { ToolkitError } from '../../shared/errors'
import { CancellationError } from '../../shared/utilities/timeoutUtils'

describe('Lambda URI Handler', function () {
    describe('load-function', function () {
        it('registers for "/lambda/load-function"', function () {
            assert.throws(() => globals.uriHandler.onPath('/lambda/load-function', () => {}))
        })

        it('parses parameters', function () {
            let query = new SearchParams({
                functionName: 'example',
            })
            assert.throws(() => parseOpenParams(query), /A region must be provided/)
            query = new SearchParams({
                region: 'example',
            })
            assert.throws(() => parseOpenParams(query), /A function name must be provided/)

            const valid = {
                functionName: 'example',
                region: 'us-east-1',
                isCfn: 'false',
            }
            query = new SearchParams(valid)
            assert.deepEqual(parseOpenParams(query), valid)
        })

        it('accepts an unqualified function ARN and returns the plain name and account', function () {
            const query = new SearchParams({
                functionName: 'arn:aws:lambda:us-east-1:123456789012:function:my-func',
                region: 'us-east-1',
            })
            assert.deepStrictEqual(parseOpenParams(query), {
                functionName: 'my-func',
                region: 'us-east-1',
                // eslint-disable-next-line unicorn/no-null -- URLSearchParams.get() returns null
                isCfn: null,
                accountId: '123456789012',
            })
        })

        it('rejects invalid function names, qualified or partial ARNs, and ARNs for another region', function () {
            for (const functionName of [
                'arn:aws:lambda:us-west-2:123456789012:function:my-func',
                'arn:aws:lambda:us-east-1:123456789012:function:my-func:prod',
                'arn:aws:lambda:us-east-1:123456789012:function:../../evil',
                'arn:aws:lambda:us-east-1:123:function:my-func',
                '123456789012:function:attacker',
                '../../evil',
                'a/b',
                'a\\b',
                'name&calc',
                '',
                'a'.repeat(65),
            ]) {
                const query = new SearchParams({ functionName, region: 'us-east-1' })
                assert.throws(() => parseOpenParams(query), /Invalid function name|must be provided/, functionName)
            }
        })

        it('rejects invalid regions', function () {
            for (const region of ['example', '../..', 'us-east-1/../..', 'evil.com#', 'US-EAST-1']) {
                const query = new SearchParams({ functionName: 'example', region })
                assert.throws(() => parseOpenParams(query), /Invalid region/, region)
            }
        })
    })

    describe('function ARN account check', function () {
        const arn = 'arn:aws:lambda:us-east-1:123456789012:function:my-func'
        let openStub: sinon.SinonStub

        function loadFunctionUri(functionName: string) {
            const query = `functionName=${encodeURIComponent(functionName)}&region=us-east-1`
            return vscode.Uri.parse(
                `vscode://${VSCODE_EXTENSION_ID_CONSTANTS.awstoolkit}/lambda/load-function?${query}`
            )
        }

        beforeEach(function () {
            openStub = sinon.stub(editLambda, 'openLambdaFolderForEdit').resolves()
        })

        afterEach(function () {
            sinon.restore()
        })

        it('opens a function ARN in the account of the current credentials, by plain name', async function () {
            sinon.stub(globals.awsContext, 'getCredentialAccountId').returns('123456789012')
            await globals.uriHandler.handleUri(loadFunctionUri(arn))
            assert.ok(openStub.calledOnceWithExactly('my-func', 'us-east-1'))
        })

        it('does not open a function ARN in another account', async function () {
            sinon.stub(globals.awsContext, 'getCredentialAccountId').returns('999999999999')
            await globals.uriHandler.handleUri(loadFunctionUri(arn))
            assert.ok(openStub.notCalled)
        })

        it('does not open a function ARN when the current account is unknown', async function () {
            sinon.stub(globals.awsContext, 'getCredentialAccountId').returns(undefined)
            await globals.uriHandler.handleUri(loadFunctionUri(arn))
            assert.ok(openStub.notCalled)
        })

        it('opens a plain function name without checking the account', async function () {
            sinon.stub(globals.awsContext, 'getCredentialAccountId').returns(undefined)
            await globals.uriHandler.handleUri(loadFunctionUri('my-func'))
            assert.ok(openStub.calledOnceWithExactly('my-func', 'us-east-1'))
        })
    })

    describe('handleLambdaUriError', function () {
        it('records cancelled result for CancellationError', function () {
            const error = new CancellationError('user')
            assert.throws(
                () => handleLambdaUriError(error, 'test-fn', 'us-east-1'),
                (e: ToolkitError) => e.cancelled === true
            )
        })

        it('records cancelled result for "canceled" message', function () {
            const error = new Error('Canceled') // vscode reload window
            assert.throws(
                () => handleLambdaUriError(error, 'test-fn', 'us-east-1'),
                (e: ToolkitError) => e.cancelled === true
            )
        })

        it('records cancelled result for "cancelled" message', function () {
            const error = new Error('Timeout token cancelled')
            assert.throws(
                () => handleLambdaUriError(error, 'test-fn', 'us-east-1'),
                (e: ToolkitError) => e.cancelled === true
            )
        })

        it('throws non-cancelled error for other errors', function () {
            const error = new Error('Unable to get function')
            assert.throws(
                () => handleLambdaUriError(error, 'test-fn', 'us-east-1'),
                (e: ToolkitError) => e.cancelled !== true
            )
        })
    })
})
