// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ requestJson: vi.fn() }));

vi.mock('../services/backendApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/backendApi')>()),
  requestJson: mocks.requestJson,
}));

const baseHealth = {
  mode: 'SOVEREIGN',
  gemini: { configured: true, model: 'gemini-3.1-pro-preview' },
  integrations: { enableSunoIntegration: false, enablePremiumVoice: false, enableAnimateArt: false },
  checkedAt: Date.now(),
};

let container: HTMLDivElement;
let root: Root | null = null;

const render = async () => {
  const { default: SystemHealthDiagnostic } = await import('../components/SystemHealthDiagnostic');
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(SystemHealthDiagnostic));
  });
  await act(async () => {});
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.requestJson.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  container.remove();
});

describe('Studio status panel', () => {
  it('says where sessions are saved and that server rendering is not set up', async () => {
    mocks.requestJson.mockResolvedValue({
      ...baseHealth,
      sessionStorage: { mode: 'browser-only' },
      serverRendering: { configured: false },
    });
    await render();
    const text = container.textContent ?? '';
    expect(text).toContain('Session saving');
    expect(text).toContain('Saved on this device (this deployment has no Core server)');
    expect(text).toContain('Server rendering');
    expect(text).toContain('Not set up · mastering and mixing run in your browser');
    expect(text).toContain('Online · gemini-3.1-pro-preview');
    expect(text).not.toContain('�');
  });

  it('shows the Core server and the audio server when they are set up', async () => {
    mocks.requestJson.mockResolvedValue({
      ...baseHealth,
      sessionStorage: { mode: 'core' },
      serverRendering: { configured: true },
    });
    await render();
    const text = container.textContent ?? '';
    expect(text).toContain('Saved to the Core server');
    expect(text).toContain('Mastering, mixing and the vocal chain can run on the audio server');
  });

  it('leaves the new rows out when an older server does not report them', async () => {
    mocks.requestJson.mockResolvedValue(baseHealth);
    await render();
    const text = container.textContent ?? '';
    expect(text).not.toContain('Session saving');
    expect(text).not.toContain('Server rendering');
    expect(text).toContain('Gemini Orchestrator');
  });
});
