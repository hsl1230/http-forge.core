import { CollectionRequestExecutor } from './collection-request-executor';
import type { IEnvironmentConfigService } from '../../types/environment-config';
import type { IHttpRequestService } from '../http/interfaces';
import type { IRequestPreparer } from './request-preparer-interfaces';
import type { IScriptExecutor } from '../script/interfaces';
import type { ICookieJar } from '../script/interfaces';
import type { RequestAuth, RequestScripts } from '../../types/types';
import type { IWebSocketClient, ISocketIoClient } from '../../types/platform';

export interface CollectionRequestExecutorFactoryOptions {
  environment: string;
  collectionScripts?: RequestScripts;
  folderScriptsChain?: RequestScripts | RequestScripts[];
  collectionName?: string;
  collectionAuth?: RequestAuth;
  onConsoleOutput?: any;
  cookieJar?: ICookieJar;
  iteration?: number;
  iterationCount?: number;
  webSocketClient?: IWebSocketClient;
  socketIoClient?: ISocketIoClient;
}

export interface ICollectionRequestExecutorFactory {
  create(options: CollectionRequestExecutorFactoryOptions): CollectionRequestExecutor;
}

export class CollectionRequestExecutorFactory implements ICollectionRequestExecutorFactory {
  constructor(
    private readonly httpService: IHttpRequestService,
    private readonly scriptExecutor: IScriptExecutor,
    private readonly envConfigService: IEnvironmentConfigService,
    private readonly requestPreparer: IRequestPreparer,
    private readonly defaultCookieJar?: ICookieJar,
    private readonly defaultWebSocketClient?: IWebSocketClient,
    private readonly defaultSocketIoClient?: ISocketIoClient
  ) {}

  create(options: CollectionRequestExecutorFactoryOptions): CollectionRequestExecutor {
    return new CollectionRequestExecutor(
      this.httpService,
      this.scriptExecutor,
      this.envConfigService,
      this.requestPreparer,
      options.environment,
      options.cookieJar ?? this.defaultCookieJar,
      options.collectionScripts,
      options.folderScriptsChain,
      options.onConsoleOutput,
      options.collectionName,
      options.collectionAuth,
      options.iteration,
      options.iterationCount,
      options.webSocketClient ?? this.defaultWebSocketClient,
      options.socketIoClient ?? this.defaultSocketIoClient
    );
  }
}
