/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import {
    assertSafeReconnectUrl,
    isSafeReconnectUrl,
    isSafeSshHostname,
    isValidSpaceArn,
    isValidSsmStreamUrl,
} from '../../../awsService/sagemaker/deeplinkValidation'

/** Characters interpreted by cmd.exe (ProxyCommand `%n` expansion) or PowerShell (`open()` on Windows). */
const shellPayloads = ['&calc', '|calc', '"&calc&"', '%COMSPEC%', '^calc', '>out', '<in', '$(calc)', '`calc`', ' calc']

describe('deeplinkValidation', function () {
    describe('isValidSpaceArn', function () {
        it('accepts space ARNs in all partitions', function () {
            for (const arn of [
                'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space',
                'arn:aws-cn:sagemaker:cn-north-1:123456789012:space/d-abc123/MySpace1',
                'arn:aws-us-gov:sagemaker:us-gov-west-1:123456789012:space/d-abc123/s',
            ]) {
                assert.strictEqual(isValidSpaceArn(arn), true, arn)
            }
        })

        it('rejects non-space ARNs and malformed values', function () {
            for (const arn of [
                '',
                'abc123',
                'arn:aws:sagemaker:us-west-2:123456789012:app/d-abc123/my-space/x',
                'arn:aws:sagemaker:us-west-2:12345:space/d-abc123/my-space',
                'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my_space',
                'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space\n',
            ]) {
                assert.strictEqual(isValidSpaceArn(arn), false, JSON.stringify(arn))
            }
        })

        for (const payload of shellPayloads) {
            it(`rejects ${JSON.stringify(payload)}`, function () {
                const arn = `arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space${payload}`
                assert.strictEqual(isValidSpaceArn(arn), false)
            })
        }
    })

    describe('isSafeSshHostname', function () {
        it('accepts hostnames built by the Toolkit', function () {
            for (const h of [
                'sm_dl_arn_._aws_._sagemaker_._us-west-2_._123456789012_._space__d-abc123__My-Space',
                'smhp_dl_ws_ns_cluster_us-east-1_123456789012',
            ]) {
                assert.strictEqual(isSafeSshHostname(h), true, h)
            }
        })

        for (const payload of [...shellPayloads, '/', ':', '\\', "'", '(', ')', ';', '\n']) {
            it(`rejects ${JSON.stringify(payload)}`, function () {
                assert.strictEqual(isSafeSshHostname(`sm_dl_host${payload}`), false)
            })
        }
    })

    describe('isValidSsmStreamUrl', function () {
        it('accepts SSM data channel URLs', function () {
            for (const url of [
                'wss://ssmmessages.us-west-2.amazonaws.com/v1/data-channel/sess-1?role=publish_subscribe',
                'wss://ssmmessages-fips.us-gov-west-1.amazonaws.com/v1/data-channel/sess-1',
                'wss://ssmmessages.cn-north-1.amazonaws.com.cn/v1/data-channel/sess-1',
            ]) {
                assert.strictEqual(isValidSsmStreamUrl(url), true, url)
            }
        })

        it('rejects other hosts, schemes, credentials, ports and special characters', function () {
            for (const url of [
                'wss://attacker.example.com/v1/data-channel/x',
                'wss://ssmmessages.us-west-2.amazonaws.com.attacker.com/x',
                'wss://xssmmessages.us-west-2.amazonaws.com/x',
                'ws://ssmmessages.us-west-2.amazonaws.com/x',
                'https://ssmmessages.us-west-2.amazonaws.com/x',
                'wss://u:p@ssmmessages.us-west-2.amazonaws.com/x',
                'wss://ssmmessages.us-west-2.amazonaws.com:444/x',
                'wss://ssmmessages.us-west-2.amazonaws.com/x#y',
                'wss://ssmmessages.us-west-2.amazonaws.com/x"y',
                'wss://ssmmessages.us-west-2.amazonaws.com/%zz',
                'not a url',
            ]) {
                assert.strictEqual(isValidSsmStreamUrl(url), false, url)
            }
        })
    })

    describe('isSafeReconnectUrl', function () {
        it('accepts SageMaker AI, SageMaker Unified Studio and loopback URLs', function () {
            for (const url of [
                'https://studio-d-abc123.studio.us-west-2.sagemaker.aws/jupyterlab',
                'https://devo.studio.us-west-2.asfiovnxocqpcry.com/hyperPod/clusters/c1/ws1',
                'https://dzd_abc123.sagemaker.us-east-1.on.aws/projects/p1/code-spaces',
                'https://d-abc123xyz789.sagemaker-gamma.us-west-2.on.aws/projects/p1/code-spaces',
                'http://localhost:4011/hyperPod/clusters/c1/ws1',
            ]) {
                assert.strictEqual(isSafeReconnectUrl(url, { allowQuery: false }), true, url)
            }
        })

        it('rejects other hosts and schemes', function () {
            for (const url of [
                'https://attacker.example.com/x',
                'https://evil.sagemaker.aws.attacker.com/x',
                'https://dzd_abc.sagemaker.us-east-1.on.aws.attacker.com/x',
                'https://sagemaker.aws.attacker.com/x',
                'http://studio.us-west-2.sagemaker.aws/x',
                'http://evil.com/x',
                'https://user@studio.us-west-2.sagemaker.aws/x',
                'https://studio.us-west-2.sagemaker.aws:8443/x',
                'file:///C:/Windows/System32/calc.exe',
                'javascript:alert(1)',
                'ms-settings:',
            ]) {
                assert.strictEqual(isSafeReconnectUrl(url, { allowQuery: true }), false, url)
            }
        })

        // `&` is a literal inside the double-quoted PowerShell string open() builds, and is needed for query strings.
        for (const payload of shellPayloads.filter((p) => p !== '&calc')) {
            it(`rejects ${JSON.stringify(payload)} anywhere in the URL`, function () {
                for (const url of [
                    `https://studio.us-west-2.sagemaker.aws/${payload}`,
                    `https://studio.us-west-2.sagemaker.aws/x?a=${payload}`,
                    `https://studio.us-west-2.sagemaker.aws/x#${payload}`,
                ]) {
                    assert.strictEqual(isSafeReconnectUrl(url, { allowQuery: true }), false, url)
                }
            })
        }

        it('rejects a query or fragment only when not allowed', function () {
            const url = 'https://studio.us-west-2.sagemaker.aws/x?a=b'
            assert.strictEqual(isSafeReconnectUrl(url, { allowQuery: false }), false)
            assert.strictEqual(isSafeReconnectUrl(url, { allowQuery: true }), true)
            assert.strictEqual(
                isSafeReconnectUrl('https://studio.us-west-2.sagemaker.aws/x#a', { allowQuery: true }),
                false
            )
        })

        it('accepts the reconnect URL built by the local server', function () {
            const base = 'https://studio-d-abc123.studio.us-west-2.sagemaker.aws/jupyterlab'
            const url = `${base}/${encodeURIComponent('my-space')}?remote_access_token_refresh=true&reconnect_identifier=${encodeURIComponent(
                'arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space'
            )}&reconnect_request_id=${encodeURIComponent('req-1')}&reconnect_callback_url=${encodeURIComponent(
                'http://localhost:1234/refresh_token'
            )}`
            assert.doesNotThrow(() => assertSafeReconnectUrl(url))
        })
    })
})
