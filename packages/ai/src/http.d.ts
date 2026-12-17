export declare function postJson(provider: string, url: string, headers: Record<string, string>, body: unknown, f?: typeof fetch, signal?: AbortSignal): Promise<any>;
export declare function safeParse(s: string | undefined): Record<string, unknown>;
