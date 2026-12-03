import { EslAgent, AgentContext, AIApprovalProposal, LiveTelemetry, CoachingEvent } from '../../types/eslAgents';
import { globalEventBus } from '../EventBus';
import { v4 as uuidv4 } from 'uuid';

export class LiveRecordingAssistant implements EslAgent {
  public name = 'Live Recording Assistant';
  public role = 'real_time_performance_coach';
  
  private lastCoachingTime = 0;
  private coachingHistory: CoachingEvent[] = [];

  constructor() {
    globalEventBus.on('telemetry:update', this.handleTelemetry.bind(this));
  }

  // Implementation of EslAgent. 
  // We don't produce timeline edits, so this just returns empty for standard Orchestrator runs.
  async analyze(context: AgentContext): Promise<AIApprovalProposal[]> {
    return [];
  }

  private handleTelemetry(data: { telemetry: LiveTelemetry, context: AgentContext }) {
    const { telemetry, context } = data;
    const now = Date.now();
    
    // Rate limit coaching to once every 2 seconds to avoid spam
    if (now - this.lastCoachingTime < 2000) return;

    const event = this.processTelemetry(telemetry, context);
    if (event) {
      this.coachingHistory.push(event);
      globalEventBus.emit('coaching_event', event);
      this.lastCoachingTime = now;
    }
  }

  private processTelemetry(telemetry: LiveTelemetry, context: AgentContext): CoachingEvent | null {
    const { peakDb, rmsDb, isClipping, isSilent } = telemetry;

    if (isSilent) return null;

    if (isClipping || peakDb > -0.5) {
      return {
        id: uuidv4(),
        timestamp: Date.now(),
        message: 'Clipping detected! Back up or lower your preamp gain.',
        type: 'level',
        severity: 'critical'
      };
    }

    if (rmsDb > -10 && peakDb < -1) {
       return {
        id: uuidv4(),
        timestamp: Date.now(),
        message: 'Too close to the mic. Proximity effect may muddy the vocal.',
        type: 'distance',
        severity: 'warning'
       };
    }

    if (rmsDb < -40 && peakDb > -20) {
      return {
        id: uuidv4(),
        timestamp: Date.now(),
        message: 'High transient to RMS ratio. Watch for plosives or sibilance.',
        type: 'performance',
        severity: 'warning'
      };
    }

    // Room Context from Digital Twin
    const twin = context.studioGraph?.twin;
    if (twin && twin.deskReflectionProximity === 'close' && rmsDb > -20) {
      return {
        id: uuidv4(),
        timestamp: Date.now(),
        message: 'Desk reflection risk. Angle the mic slightly up if possible.',
        type: 'room',
        severity: 'info'
      };
    }

    // If signal is healthy
    if (peakDb > -18 && peakDb < -6 && rmsDb < -12) {
      return {
        id: uuidv4(),
        timestamp: Date.now(),
        message: 'Good level. Nice take.',
        type: 'level',
        severity: 'info'
      };
    }

    return null;
  }

  public getCoachingSummary() {
    return [...this.coachingHistory];
  }
  
  public clearHistory() {
    this.coachingHistory = [];
    this.lastCoachingTime = -2000;
  }
}

export const liveRecordingAssistant = new LiveRecordingAssistant();
