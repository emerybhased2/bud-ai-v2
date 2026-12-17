// Standalone worker process: `node dist/worker.js` (run the API with inlineWorker=false to scale workers independently).
import { PrismaClient } from '@bloom/db';
import { getProvider } from '@bloom/ai';
import { ProcessSandbox, DockerSandbox } from '@bloom/sandbox';
import { startWorker } from './runner.js';
const masterKey = process.env.MASTER_KEY; if (!masterKey || masterKey.length < 16) { console.error('MASTER_KEY required'); process.exit(1); }
const docker = process.env.SANDBOX_DRIVER === 'docker';
if (!docker && process.env.NODE_ENV === 'production' && process.env.ALLOW_INSECURE_SANDBOX !== '1') { console.error('SANDBOX_DRIVER=docker required in production'); process.exit(1); }
startWorker({ prisma: new PrismaClient(), redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379', masterKey, providerFor: getProvider,
  sandboxFactory: async (dir, projectId) => docker ? new DockerSandbox(dir, { name: `bloom-p-${projectId}`, image: process.env.SANDBOX_IMAGE, network: process.env.SANDBOX_NETWORK === 'egress' ? 'egress' : 'internal' }).start() : new ProcessSandbox(dir).init() });
console.log('worker started');
