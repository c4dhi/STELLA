import { serializableServerMetrics } from './server-metrics.service.js';

describe('serializableServerMetrics (#235)', () => {
  it('turns every BigInt into a decimal string, so JSON.stringify works', () => {
    const metrics: any = {
      cpuUsage: 12,
      memoryTotal: 34359738368n,
      memoryUsed: 1024n,
      memoryFree: 34359737344n,
      gpuMemoryUsed: null,
      gpuMemoryTotal: 8n,
      gpus: [{ name: 'GPU', memoryUsed: 1n, memoryTotal: 2n }],
      k8sMemoryUsed: null,
    };
    expect(() => JSON.stringify(metrics)).toThrow(/BigInt/);
    const out = serializableServerMetrics(metrics);
    expect(JSON.parse(JSON.stringify(out))).toMatchObject({
      cpuUsage: 12,
      memoryTotal: '34359738368',
      memoryUsed: '1024',
      gpuMemoryUsed: null,
      gpuMemoryTotal: '8',
      gpus: [{ memoryUsed: '1', memoryTotal: '2' }],
      k8sMemoryUsed: null,
    });
  });
});
