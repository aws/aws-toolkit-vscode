/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * True if `region` can safely be used as the region label of an AWS endpoint hostname
 * (`<service>.<region>.amazonaws.com`).
 *
 * Some bundled SDK clients (e.g. `@aws-sdk/client-sso-oidc` < 3.731) do not validate the region, so a region like
 * `evil.com#` resolves the endpoint to `https://oidc.evil.com`. Check any region that is not from a fixed list.
 */
export function isValidRegionHostLabel(region: string): boolean {
    return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(region)
}

/**
 * True if `region` looks like an AWS region name, e.g. `us-east-1`, `us-gov-west-1`, `cn-north-1`, `eusc-de-east-1`.
 * Stricter than {@link isValidRegionHostLabel}; use it for regions from untrusted input such as deeplinks.
 */
export function isValidAwsRegionName(region: string): boolean {
    return /^[a-z]{2,4}(-[a-z]+)+-\d{1,2}$/.test(region)
}
