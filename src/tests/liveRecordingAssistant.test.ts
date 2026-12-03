import { describe, it, expect, beforeEach, vi } from 'vitest';
import { liveRecordingAssistant } from '../services/agents/LiveRecordingAssistant';
import { globalEventBus } from '../services/EventBus';
import { LiveTelemetry, AgentContext } from '../types/eslAgents';

describe('LiveRecordingAssistant', () => {
  let context: AgentContext;

  beforeEach(() => {
    liveRecordingAssistant.clearHistory();
    // Reset rate limiter manually since it's private, or we just manipulate Date.now
    vi.useFakeTimers();
    vi.setSystemTime(0);
    
    context = {
      project: {
        metadata: {
          id: 'test_project',
          artist: 'Test Artist',
          songName: 'Test',
          bpm: 120,
          keySignature: 'C',
          timeSignature: [4, 4],
          sampleRate: 44100,
          createdAt: '',
          updatedAt: '',
        },
        tracks: [],
        markers: [],
        version: '2.0.0',
      }
    };
  });

  const sendTelemetry = (telemetry: Partial<LiveTelemetry>, ctx = context) => {
    globalEventBus.emit('telemetry:update', {
      telemetry: {
        peakDb: -10,
        rmsDb: -20,
        isClipping: false,
        isSilent: false,
        timestamp: Date.now(),
        ...telemetry
      },
      context: ctx
    });
  };

  it('emits critical coaching event on clipping', () => {
    let eventFired = false;
    const handler = (e: any) => {
      eventFired = true;
      expect(e.severity).toBe('critical');
      expect(e.type).toBe('level');
      expect(e.message).toContain('Clipping');
    };
    globalEventBus.on('coaching_event', handler);

    sendTelemetry({ isClipping: true, peakDb: 0 });
    expect(eventFired).toBe(true);
    globalEventBus.off('coaching_event', handler);
  });

  it('emits distance warning on high RMS / low peak', () => {
    let eventFired = false;
    const handler = (e: any) => {
      eventFired = true;
      expect(e.severity).toBe('warning');
      expect(e.type).toBe('distance');
      expect(e.message).toContain('Too close');
    };
    globalEventBus.on('coaching_event', handler);

    vi.setSystemTime(3000); // Advance past rate limit
    sendTelemetry({ rmsDb: -8, peakDb: -2 });
    expect(eventFired).toBe(true);
    globalEventBus.off('coaching_event', handler);
  });

  it('emits good level message on clean telemetry', () => {
    let eventFired = false;
    const handler = (e: any) => {
      eventFired = true;
      expect(e.severity).toBe('info');
      expect(e.type).toBe('level');
      expect(e.message).toContain('Good level');
    };
    globalEventBus.on('coaching_event', handler);

    vi.setSystemTime(6000);
    sendTelemetry({ peakDb: -12, rmsDb: -25 });
    expect(eventFired).toBe(true);
    globalEventBus.off('coaching_event', handler);
  });

  it('emits room warning when digital twin reflects risk', () => {
    let eventFired = false;
    const handler = (e: any) => {
      eventFired = true;
      expect(e.severity).toBe('info');
      expect(e.type).toBe('room');
      expect(e.message).toContain('Desk reflection risk');
    };
    globalEventBus.on('coaching_event', handler);

    const ctx = {
      ...context,
      studioGraph: {
        id: 'graph',
        fingerprints: {},
        recordingRiskScore: 0,
        monitoringBiasScore: 0,
        recommendedSetupMoves: [],
        councilContextNotes: [],
        twin: {
           id: 'twin',
           timestamp: '',
           deskReflectionProximity: 'close',
           standingWaveRisk: 'low',
           monitoringSymmetry: 'symmetrical'
        }
      } as any
    };

    vi.setSystemTime(9000);
    sendTelemetry({ peakDb: -10, rmsDb: -15 }, ctx);
    expect(eventFired).toBe(true);
    globalEventBus.off('coaching_event', handler);
  });

  it('rate limits coaching events', () => {
    let fireCount = 0;
    // Named so it can actually be removed; an anonymous handler cannot be passed
    // to off(), so this listener leaked into subsequent tests.
    const countHandler = () => { fireCount++; };
    globalEventBus.on('coaching_event', countHandler);

    vi.setSystemTime(12000);
    sendTelemetry({ isClipping: true }); // Fires
    sendTelemetry({ isClipping: true }); // Ignored (rate limit)
    
    vi.setSystemTime(13000);
    sendTelemetry({ isClipping: true }); // Ignored
    
    vi.setSystemTime(15000);
    sendTelemetry({ isClipping: true }); // Fires

    expect(fireCount).toBe(2);
    globalEventBus.off('coaching_event', countHandler);
  });

  it('does not mutate timeline or return proposals from analyze()', async () => {
    const proposals = await liveRecordingAssistant.analyze(context);
    expect(proposals.length).toBe(0);
  });
});
