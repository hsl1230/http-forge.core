/**
 * Request Executor Service (Facade Pattern)
 * 
 * Single Responsibility: Orchestrate the complete request execution flow
 * Facade Pattern: Provides simplified interface to complex subsystem
 */

import { IHttpClient } from '../../types/platform';
import {
    HttpRequest,
    HttpResponse,
    RequestOverrides,
    ScriptResult,
    UnifiedCollection,
    UnifiedFolder,
    UnifiedRequest,
    RequestScripts
} from '../../types/types';
import { ForgeEnv, IForgeEnv } from '../environment/forge-env';
import { HttpRequestService } from '../http/http-request-service';
import { InterceptorChain } from '../http/interceptor-chain';
import { IHttpRequestService } from '../http/interfaces';
import { IRequestPreprocessor, RequestPreprocessor } from '../http/request-preprocessor';
import { UrlBuilder } from '../http/url-builder';
import { RequestPreparer } from './request-preparer';
import { CollectionRequestExecutor } from './collection-request-executor';
import { IScriptExecutor, PreRequestScriptContext, PreRequestScriptResult, PostResponseScriptResult, ScriptSource } from '../script/interfaces';
import { ScriptExecutor } from '../script/script-executor';
import { parseResponseCookieDetails, requestScriptSources } from '../script/script-utils';

/**
 * Options for request execution
 */
export interface ExecuteOptions {
    /** Environment to use (defaults to active) */
    environment?: string;
    /** Override request properties */
    overrides?: RequestOverrides;
    /** Skip pre-request scripts */
    skipPreRequest?: boolean;
    /** Skip post-response scripts */
    skipPostResponse?: boolean;
    /** Additional variables to merge */
    additionalVariables?: Record<string, string>;
    /** Timeout override */
    timeout?: number;
    /** Callback when scripts modify environment variables */
    onEnvironmentChange?: (action: 'set' | 'unset' | 'clear', key?: string, value?: string) => void;
}

/**
 * Complete execution result
 */
export interface ExecuteResult {
    /** The HTTP response */
    response: HttpResponse;
    /** Pre-request script result */
    preRequestResult?: ScriptResult;
    /** Post-response script result (tests) */
    postResponseResult?: ScriptResult;
    /** Total execution time (ms) */
    totalTime: number;
    /** The final request after interpolation and script modifications */
    finalRequest: HttpRequest;
    /** Variables after execution */
    variables: {
        environment: Record<string, string>;
        local: Record<string, string>;
    };
}

/**
 * Request Executor - Main execution engine
 */
export class RequestExecutor {
    private scriptExecutor: IScriptExecutor;
    private readonly httpRequestService: IHttpRequestService;
    
    constructor(
        private readonly httpClient: IHttpClient,
        private readonly forgeEnv: IForgeEnv,
        private readonly cookieJar?: any,  // ICookieJar - optional for cookie support in scripts
        private readonly preprocessor?: IRequestPreprocessor,
        options?: {
            forgeRoot?: string;
            scriptExecutor?: IScriptExecutor;
            /** Injected HTTP request service (DI). Falls back to constructing one from httpClient. */
            httpRequestService?: IHttpRequestService;
            /** Injected request preparer (DI). Falls back to constructing one internally. */
            requestPreparer?: any;
            scriptScope?: 'shared' | 'isolated';
            scriptTimeout?: number;
        }
    ) {
        // Resolve the HTTP request service (injected via DI, or constructed as fallback)
        const httpRequestService: IHttpRequestService = options?.httpRequestService ?? new HttpRequestService(
            new UrlBuilder(),
            new InterceptorChain(),
            httpClient
        );
        this.httpRequestService = httpRequestService;

        if (options?.scriptExecutor) {
            this.scriptExecutor = options.scriptExecutor;
        } else {
            const modulePaths = options?.forgeRoot
                ? [require('path').join(options.forgeRoot, 'modules')]
                : [];
            this.scriptExecutor = new ScriptExecutor(httpRequestService, modulePaths, undefined, options?.scriptScope ?? 'shared', options?.scriptTimeout ?? 5000);
        }
    }
    
    /**
     * Execute a request with full pipeline
     * Uses RequestScriptSession for shared VM context between pre-request and post-response scripts
     */
    async execute(
        request: UnifiedRequest,
        collection: UnifiedCollection,
        options: ExecuteOptions = {}
    ): Promise<ExecuteResult> {
        if (request.requestType === 'websocket') {
            throw new Error('WebSocket requests are not supported by the HTTP request executor');
        }
        const startTime = Date.now();

        // Delegate to CollectionRequestExecutor so there is a single execution
        // pipeline (consolidation of debt #1). The result is mapped back to the
        // legacy ExecuteResult shape for backward compatibility.
        const folderPath = this.findFolderPath(collection, request.id);
        const collectionScripts = collection.scripts;
        const folderScriptsChain = (Array.isArray(folderPath) ? folderPath : []).map((f) => f.scripts).filter(Boolean) as RequestScripts[];

        const environmentName = this.forgeEnv.getActiveEnvironment?.() || 'default';
        const makeEnv = (extra?: Record<string, string>) =>
            ForgeEnv.create({ ...this.forgeEnv.getAll(), ...(extra || {}) });

        const envConfigService = {
            getResolvedEnvironment: (name: string) => ({
                name,
                variables: { ...this.forgeEnv.getAll() },
                headers: {},
            }),
            getGlobalVariables: () => ({ ...this.forgeEnv.getGlobals() }),
            getSelectedEnvironment: () => environmentName,
            setEnvironmentVariable: (key: string, value: unknown) => {
                this.forgeEnv.set(key, String(value));
            },
            deleteEnvironmentVariable: (key: string) => {
                this.forgeEnv.set(key, '');
            },
            clearEnvironmentVariables: () => {},
            setGlobalVariable: (key: string, value: unknown) => {
                this.forgeEnv.setGlobal(key, String(value));
            },
            deleteGlobalVariable: (key: string) => {
                this.forgeEnv.unsetGlobal(key);
            },
            clearGlobalVariables: () => {
                this.forgeEnv.clearGlobals();
            },
            getEnvironmentVariableLocals: () => ({}),
            resolveVariables: (text: string) => this.forgeEnv.resolve(text),
            resolveVariablesWithExtra: (text: string, extra: Record<string, string>) =>
                makeEnv(extra).resolve(text),
            resolveVariablesInObject: <T extends Record<string, any>>(obj: T) =>
                this.forgeEnv.resolveObject(obj) as T,
            resolveVariablesInObjectWithExtra: <T extends Record<string, any>>(obj: T, extra: Record<string, string>) =>
                makeEnv(extra).resolveObject(obj) as T,
            loadConfigs: () => {},
        } as unknown as import('../../types/environment-config').IEnvironmentConfigService;

        const httpService = this.httpRequestService;
        const requestPreparer = new RequestPreparer(
            envConfigService,
            httpService,
            this.preprocessor || new RequestPreprocessor(),
            undefined,
            undefined,
            undefined
        );

        const execRequest: import('../../types/types').ExecutionRequest = {
            id: request.id,
            name: request.name,
            method: request.method,
            url: request.url,
            headers: (() => {
                const r: Record<string, string> = {};
                if (Array.isArray(request.headers)) {
                    for (const h of request.headers) {
                        if (h.enabled !== false) r[h.key] = h.value;
                    }
                }
                if (options.overrides?.headers) {
                    Object.assign(r, options.overrides.headers);
                }
                return r;
            })(),
            query: (() => {
                const r: Record<string, string> = {};
                if (Array.isArray(request.query)) {
                    for (const q of request.query) {
                        if (q.enabled !== false) r[q.key] = q.value;
                    }
                }
                return r;
            })(),
            body: options.overrides?.body || request.body,
            scripts: request.scripts,
            auth: request.auth,
            settings: request.settings,
        };
        if (options.overrides?.url) execRequest.url = options.overrides.url;
        if (options.overrides?.method) execRequest.method = options.overrides.method;

        // Honour skip flags by stripping the corresponding script phases.
        const reqScripts = { ...(request.scripts || {}) };
        if (options.skipPreRequest) delete reqScripts.preRequest;
        if (options.skipPostResponse) delete reqScripts.postResponse;
        execRequest.scripts = reqScripts;

        const skipCollection = options.skipPreRequest || options.skipPostResponse;
        const effectiveCollectionScripts = skipCollection
            ? {
                preRequest: options.skipPreRequest ? undefined : collection.scripts?.preRequest,
                postResponse: options.skipPostResponse ? undefined : collection.scripts?.postResponse,
            }
            : collection.scripts;
        const folderChain = skipCollection
            ? folderScriptsChain.map((s) => ({
                preRequest: options.skipPreRequest ? undefined : s?.preRequest,
                postResponse: options.skipPostResponse ? undefined : s?.postResponse,
            }))
            : folderScriptsChain;

        const executor = this.createCollectionExecutor(
            httpService,
            envConfigService,
            requestPreparer,
            environmentName,
            effectiveCollectionScripts as any,
            folderChain as any,
            collection
        );
        executor.setCollectionVariables(collection.variables || {});

        const variables = { ...(options.additionalVariables || {}) };

        const result = await executor.execute(execRequest, variables);

        const finalRequest = result.executedRequest || execRequest;
        return {
            response: result.response,
            preRequestResult: result.preScriptResult
                ? {
                    success: (result.preScriptResult as { success?: boolean }).success ?? true,
                    error: (result.preScriptResult as { error?: string }).error,
                    modifiedRequest: (result.preScriptResult as { modifiedRequest?: Partial<HttpRequest> }).modifiedRequest,
                    modifiedVariables: (result.preScriptResult as { modifiedVariables?: Record<string, string>; nonGlobalVariables?: Record<string, string> }).modifiedVariables
                        ?? (result.preScriptResult as { nonGlobalVariables?: Record<string, string> }).nonGlobalVariables,
                    modifiedEnvironment: (result.preScriptResult as { modifiedEnvironmentVariables?: Record<string, string> }).modifiedEnvironmentVariables,
                    modifiedGlobals: (result.preScriptResult as { modifiedGlobals?: Record<string, string> }).modifiedGlobals,
                    modifiedCollectionVariables: (result.preScriptResult as { modifiedCollectionVariables?: Record<string, string> }).modifiedCollectionVariables,
                    consoleOutput: (result.preScriptResult as { consoleOutput?: string[] }).consoleOutput,
                }
                : undefined,
            postResponseResult: result.postScriptResult
                ? {
                    success: true,
                    assertions: (result.postScriptResult as { testResults?: unknown[] }).testResults as any,
                    consoleOutput: (result.postScriptResult as { consoleOutput?: string[] }).consoleOutput,
                    modifiedVariables: (result.postScriptResult as { modifiedVariables?: Record<string, string>; nonGlobalVariables?: Record<string, string> }).modifiedVariables
                        ?? (result.postScriptResult as { nonGlobalVariables?: Record<string, string> }).nonGlobalVariables,
                    modifiedEnvironment: (result.postScriptResult as { modifiedEnvironmentVariables?: Record<string, string> }).modifiedEnvironmentVariables,
                    modifiedGlobals: (result.postScriptResult as { modifiedGlobals?: Record<string, string> }).modifiedGlobals,
                    modifiedCollectionVariables: (result.postScriptResult as { modifiedCollectionVariables?: Record<string, string> }).modifiedCollectionVariables,
                }
                : undefined,
            totalTime: result.duration,
            finalRequest: finalRequest as any,
            variables: {
                environment: result.modifiedEnvironmentVariables || {},
                local: result.modifiedVariables || {},
            },
        };
    }

    /**
     * Factory for the canonical collection executor. Subclasses or callers that
     * want to inject a pre-built executor (DI) can override this method; the
     * default constructs one from the legacy facade's synthesized services.
     */
    protected createCollectionExecutor(
        httpService: any,
        envConfigService: any,
        requestPreparer: any,
        environmentName: string,
        collectionScripts: any,
        folderChain: any,
        collection: UnifiedCollection
    ): CollectionRequestExecutor {
        return new CollectionRequestExecutor(
            httpService,
            this.scriptExecutor,
            envConfigService,
            requestPreparer,
            environmentName,
            this.cookieJar,
            collectionScripts,
            folderChain,
            undefined,
            collection.name,
            collection.auth
        );
    }

    /**
     * Execute a simple request without collection context
     */
    async executeSimple(
        request: HttpRequest,
        options: {
            variables?: Record<string, string>;
            timeout?: number;
        } = {}
    ): Promise<HttpResponse> {
        const variables = { ...this.forgeEnv.getAll(), ...(options.variables || {}) };
        const env = ForgeEnv.create(variables);
        let finalRequest: HttpRequest = {
            ...request,
            url: env.resolvePath(request.url),
            headers: env.resolveObject(request.headers || {}),
            body: typeof request.body === 'string' ? env.resolve(request.body) : request.body,
        };
        if (options.timeout) {
            finalRequest = { ...finalRequest, timeout: options.timeout };
        }
        return this.httpClient.send(finalRequest);
    }

    /**
     * Build HttpRequest from UnifiedRequest
     */
    private buildHttpRequest(
        request: UnifiedRequest,
        overrides?: RequestOverrides
    ): HttpRequest {
        // Build URL with query params
        let url = request.url;
        
        if (request.query && request.query.length > 0) {
            const params = new URLSearchParams();
            for (const param of request.query) {
                if (param.enabled !== false) {
                    params.append(param.key, param.value);
                }
            }
            url += (url.includes('?') ? '&' : '?') + params.toString();
        }
        
        // Apply overrides
        const finalUrl = overrides?.url || url;
        const finalMethod = overrides?.method || request.method;
        // Convert headers array to Record
        const headerRecord: Record<string, string> = {};
        if (request.headers && Array.isArray(request.headers)) {
            for (const header of request.headers) {
                if (header.enabled !== false) {
                    headerRecord[header.key] = header.value;
                }
            }
        }
        const finalHeaders = { ...headerRecord, ...(overrides?.headers || {}) };
        
        // Convert body
        let body: any;
        const requestBody = overrides?.body || request.body;
        
        if (requestBody) {
            if (typeof requestBody === 'string') {
                body = requestBody;
            } else if (this.preprocessor && requestBody.type) {
                if (requestBody.type === 'graphql') {
                    // Defer GraphQL encoding to AFTER interpolation so that
                    // {{var}} placeholders are substituted as bare text before
                    // JSON.parse runs on the query/variables. This matches
                    // Postman's behaviour where raw-text substitution precedes
                    // parsing, allowing numeric vars (Int!, Float!) to arrive
                    // as unquoted literals in the variables object.
                    body = typeof requestBody.content === 'string'
                        ? requestBody.content
                        : JSON.stringify(requestBody.content);
                } else if (requestBody.type === 'form-data') {
                    body = this.buildMultipartFormData(requestBody);
                } else {
                    // All other types (urlencoded, raw, binary):
                    // encode immediately — no variable placeholders in their
                    // structural fields that need raw-text substitution.
                    const encoded = this.preprocessor.encodeBody(requestBody);
                    body = encoded != null ? String(encoded) : undefined;
                }
            } else if (requestBody.content) {
                body = typeof requestBody.content === 'string' 
                    ? requestBody.content 
                    : JSON.stringify(requestBody.content);
            }
        }
        
        // Auto-set Content-Type header based on body type (same as VS Code plugin)
        if (this.preprocessor && requestBody && requestBody.type !== 'form-data') {
            this.preprocessor.setContentTypeHeader(finalHeaders, requestBody);
        }
        
        return {
            url: finalUrl,
            method: finalMethod,
            headers: finalHeaders,
            body,
            timeout: overrides?.timeout || request.settings?.timeout,
            settings: {
                ...request.settings,
                ...overrides?.settings
            }
        };
    }
    
    /**
     * Interpolate variables in request using ForgeEnv
     * Handles both {{variable}} and :pathParam patterns in URL
     */
    private interpolateRequest(
        request: HttpRequest,
        variables: Record<string, string>
    ): HttpRequest {
        // Create a temporary ForgeEnv with merged variables for interpolation
        const env = ForgeEnv.create(variables);
        const requestBody = request.body;

        let resolvedBody: any = requestBody;
        if (typeof requestBody === 'string') {
            resolvedBody = env.resolve(requestBody);
        } else if (requestBody instanceof FormData || requestBody instanceof URLSearchParams) {
            resolvedBody = requestBody;
        } else if (requestBody && typeof requestBody === 'object') {
            resolvedBody = env.resolve(requestBody);
        }
        
        return {
            ...request,
            // Use resolvePath for URL to handle both {{var}} and :param patterns
            url: env.resolvePath(request.url),
            headers: env.resolveObject(request.headers),
            body: resolvedBody
        };
    }

    /**
     * Convert Postman form-data entries into a native FormData body so fetch can
     * send a real multipart request with an auto-generated boundary.
     */
    private buildMultipartFormData(requestBody: UnifiedRequest['body']): FormData | undefined {
        if (!requestBody || requestBody.type !== 'form-data' || !Array.isArray(requestBody.content)) {
            return undefined;
        }

        const formData = new FormData();
        for (const entry of requestBody.content as Array<{ key?: string; value?: any; enabled?: boolean }>) {
            if (!entry?.key || entry.enabled === false) {
                continue;
            }

            formData.append(entry.key, entry.value == null ? '' : String(entry.value));
        }

        return formData;
    }

    /**
     * Build script chain for a request
     * Returns scripts in execution order: collection → folders → request
     */
    private buildScriptChain(
        request: UnifiedRequest,
        collection: UnifiedCollection,
        folderPath: UnifiedFolder[] = []
    ): { preRequest: ScriptSource[]; postResponse: ScriptSource[] } {
        const preRequest: ScriptSource[] = [];
        const postResponse: ScriptSource[] = [];

        // 1. Collection-level scripts
        preRequest.push(...requestScriptSources(collection.scripts, 'preRequest'));
        postResponse.push(...requestScriptSources(collection.scripts, 'postResponse'));

        // 2. Folder-level scripts (in order from root to leaf)
        for (const folder of folderPath) {
            preRequest.push(...requestScriptSources(folder.scripts, 'preRequest'));
            postResponse.push(...requestScriptSources(folder.scripts, 'postResponse'));
        }

        // 3. Request-level scripts
        preRequest.push(...requestScriptSources(request.scripts, 'preRequest'));
        postResponse.push(...requestScriptSources(request.scripts, 'postResponse'));

        return { preRequest, postResponse };
    }
    
    /**
     * Find the folder path from collection root to a request
     * Returns array of folders in order from root to parent
     */
    private findFolderPath(
        collection: UnifiedCollection,
        requestId: string
    ): UnifiedFolder[] {
        const path: UnifiedFolder[] = [];
        
        const search = (items: (UnifiedFolder | UnifiedRequest)[], currentPath: UnifiedFolder[]): boolean => {
            for (const item of items) {
                if (item.type === 'request' && item.id === requestId) {
                    path.push(...currentPath);
                    return true;
                }
                
                if (item.type === 'folder') {
                    const newPath = [...currentPath, item];
                    if (search(item.items, newPath)) {
                        return true;
                    }
                }
            }
            return false;
        };
        
        search(collection.items, []);
        return path;
    }
}