/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Disposable } from 'vscode'
import { LanguageClient } from 'vscode-languageclient/node'
import { HookSummary, ListHooksRequest, GetHookConfigurationRequest } from './hooksRequestTypes'
import { handleLspError } from '../utils/onlineErrorHandler'

type HooksChangeListener = (hooks: HookSummary[]) => void

export class HooksManager implements Disposable {
    private hooks: HookSummary[] = []
    private nextToken?: string
    private loaded = false
    private loadFailed = false
    private generation = 0
    private configurationGeneration = 0
    private pendingLoad?: Promise<void>
    private readonly listeners: HooksChangeListener[] = []
    private readonly configurations = new Map<string, Promise<string>>()

    constructor(private readonly client: LanguageClient) {}

    addListener(listener: HooksChangeListener): void {
        this.listeners.push(listener)
    }

    get(): HookSummary[] {
        return [...this.hooks]
    }

    hasMore(): boolean {
        return this.nextToken !== undefined
    }

    isLoaded(): boolean {
        return this.loaded
    }

    async ensureLoaded(): Promise<void> {
        if (!this.loaded && !this.loadFailed) {
            await this.loadFirstPage()
        }
    }

    async loadMore(): Promise<void> {
        if (!this.nextToken) {
            return
        }
        await this.loadHooks(true)
    }

    async refresh(): Promise<void> {
        this.reset()
        await this.loadFirstPage()
    }

    clear(): void {
        this.reset()
        this.notifyListeners()
    }

    private reset(): void {
        this.hooks = []
        this.nextToken = undefined
        this.loaded = false
        this.loadFailed = false
        this.pendingLoad = undefined
        this.generation++
        this.invalidateConfigurations()
    }

    private notifyListeners(): void {
        for (const listener of this.listeners) {
            listener(this.get())
        }
    }

    dispose(): void {}

    async getConfiguration(typeName: string): Promise<string> {
        const response = await this.client.sendRequest(GetHookConfigurationRequest, { typeName })
        return response.configuration
    }

    getCachedConfiguration(typeName: string): Promise<string> {
        const cached = this.configurations.get(typeName)
        if (cached) {
            return cached
        }
        const generation = this.configurationGeneration
        const pending = this.getConfiguration(typeName).then(
            (configuration) =>
                generation === this.configurationGeneration ? configuration : this.getCachedConfiguration(typeName),
            (error) => {
                if (generation === this.configurationGeneration) {
                    throw error
                }
                return this.getCachedConfiguration(typeName)
            }
        )
        this.configurations.set(typeName, pending)
        pending.catch(() => {
            if (this.configurations.get(typeName) === pending) {
                this.configurations.delete(typeName)
            }
        })
        return pending
    }

    invalidateConfigurations(): void {
        this.configurationGeneration++
        this.configurations.clear()
    }

    private loadFirstPage(): Promise<void> {
        if (!this.pendingLoad) {
            const pending = this.loadHooks().finally(() => {
                if (this.pendingLoad === pending) {
                    this.pendingLoad = undefined
                }
            })
            this.pendingLoad = pending
        }
        return this.pendingLoad
    }

    private async loadHooks(loadMore = false): Promise<void> {
        const generation = this.generation
        try {
            const response = await this.client.sendRequest(ListHooksRequest, { loadMore })
            if (generation !== this.generation) {
                return
            }
            this.hooks = response.hooks
            this.nextToken = response.nextToken
            this.loaded = true
            this.notifyListeners()
        } catch (error) {
            if (generation !== this.generation) {
                return
            }
            if (!loadMore) {
                this.hooks = []
                this.nextToken = undefined
                this.loadFailed = true
                this.notifyListeners()
            }
            await handleLspError(error, 'Error loading hooks')
        }
    }
}
