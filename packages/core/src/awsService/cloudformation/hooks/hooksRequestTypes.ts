/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { RequestType } from 'vscode-languageserver-protocol'

export type HookSummary = {
    typeName: string
    typeArn: string
    defaultVersionId?: string
    description?: string
    lastUpdated?: string
}

export type ListHooksParams = {
    loadMore?: boolean
}

export type ListHooksResult = {
    hooks: HookSummary[]
    nextToken?: string
}

export const ListHooksRequest = new RequestType<ListHooksParams, ListHooksResult, void>('aws/cfn/hooks/list')

export type GetHookConfigurationParams = {
    typeName: string
}

export type GetHookConfigurationResult = {
    configuration: string
}

export const GetHookConfigurationRequest = new RequestType<
    GetHookConfigurationParams,
    GetHookConfigurationResult,
    void
>('aws/cfn/hooks/getConfiguration')
