import { describe, expect, it } from 'vitest';
import { describeGeminiEndpointHost } from './vertexEndpoint';

describe('describeGeminiEndpointHost', () => {
  it('global は地域なしのホスト', () => {
    expect(describeGeminiEndpointHost('global')).toBe('aiplatform.googleapis.com');
  });

  it.each(['us', 'eu'])('%s は多地域エンドポイント', (location) => {
    expect(describeGeminiEndpointHost(location)).toBe(`aiplatform.${location}.rep.googleapis.com`);
  });

  it('それ以外の地域は {location}-aiplatform.googleapis.com', () => {
    expect(describeGeminiEndpointHost('asia-northeast1')).toBe('asia-northeast1-aiplatform.googleapis.com');
  });
});
