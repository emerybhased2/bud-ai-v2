export class ProviderError extends Error {
    provider;
    status;
    body;
    constructor(provider, status, body) {
        super(`${provider} API error ${status}: ${body.slice(0, 300)}`);
        this.provider = provider;
        this.status = status;
        this.body = body;
    }
}
