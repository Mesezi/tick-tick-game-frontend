import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../api/client';

describe('voice token API', () => {
  afterEach(() => {
    apiClient.setToken(null);
    vi.unstubAllGlobals();
  });

  it('requests a room-scoped token with the game auth token', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            url: 'wss://voice.example.test',
            roomName: 'game-ABC123-round-2',
            token: 'temporary-token',
            expiresInSeconds: 180,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    apiClient.setToken('game-auth-token');

    await expect(apiClient.getVoiceToken('ROOM/123')).resolves.toMatchObject({
      url: 'wss://voice.example.test',
      roomName: 'game-ABC123-round-2',
      token: 'temporary-token',
      expiresInSeconds: 180,
    });

    const [requestUrl, requestInit] = fetchMock.mock.calls[0];
    expect(requestUrl).toContain('/api/rooms/ROOM%2F123/voice-token');
    expect(requestInit?.method).toBe('POST');
    expect(new Headers(requestInit?.headers).get('Authorization')).toBe('Bearer game-auth-token');
  });

  it('rejects a successful response with invalid voice credentials', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: { url: 'wss://voice.example.test', roomName: 'game-room', token: '', expiresInSeconds: 180 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiClient.getVoiceToken('ABC123')).rejects.toThrow(
      'The voice token response was invalid.',
    );
  });
});
