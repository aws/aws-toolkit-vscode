/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import { OidcClient } from '../../../auth/sso/clients'
import { isValidAwsRegionName, isValidRegionHostLabel } from '../../../shared/utilities/regionValidation'

const maliciousRegions = ['evil.com#', 'evil.com/', 'us-east-1.evil.com', '../x', 'a b', '']

describe('SSO region guard', function () {
    const authorizeRequest = {
        responseType: 'code',
        clientId: 'client',
        redirectUri: 'http://127.0.0.1/oauth/callback',
        scopes: [],
        state: 'state',
        codeChallenge: 'challenge',
        codeChallengeMethod: 'S256',
    }

    it('builds the authorize URL for a valid region', async function () {
        const url = await OidcClient.create('us-east-1').authorize(authorizeRequest)
        assert.ok(url.startsWith('https://oidc.us-east-1.amazonaws.com/authorize?'))
    })

    // '' is excluded: the SDK already rejects a missing region.
    for (const region of maliciousRegions.filter((r) => r !== '')) {
        it(`does not build an authorize URL for ${JSON.stringify(region)}`, async function () {
            await assert.rejects(OidcClient.create(region).authorize(authorizeRequest), (e: any) => {
                return e.code === 'InvalidSsoRegion'
            })
        })

        it(`does not send OIDC requests for ${JSON.stringify(region)}`, async function () {
            await assert.rejects(
                OidcClient.create(region).registerClient({ clientName: 'x', clientType: 'public' }, 'https://x'),
                (e: any) => e.code === 'InvalidSsoRegion'
            )
        })
    }
})

describe('regionValidation', function () {
    it('accepts real region names', function () {
        for (const r of [
            'us-east-1',
            'us-gov-west-1',
            'cn-north-1',
            'ap-southeast-5',
            'us-isob-east-1',
            'eusc-de-east-1',
        ]) {
            assert.strictEqual(isValidAwsRegionName(r), true, r)
            assert.strictEqual(isValidRegionHostLabel(r), true, r)
        }
    })

    it('rejects values that change the endpoint host', function () {
        for (const r of maliciousRegions) {
            assert.strictEqual(isValidAwsRegionName(r), false, r)
            assert.strictEqual(isValidRegionHostLabel(r), false, r)
        }
    })
})
