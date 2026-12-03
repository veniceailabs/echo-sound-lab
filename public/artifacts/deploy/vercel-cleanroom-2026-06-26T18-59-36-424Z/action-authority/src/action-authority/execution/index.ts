/**
 * Action Authority: Execution Engine
 * Multi-domain execution infrastructure (downstream of Authority Layer)
 */

// Core types and interfaces
export {
  ExecutionDomain,
  BridgeType,
  createWorkOrder,
  createExecutionResult,
} from './work-order';

export type {
  AAWorkOrder,
  AAExecutionResult,
  IExecutionBridge,
} from './work-order';

// Dispatcher (switchboard)
export { AAExecutionDispatcher, getExecutionDispatcher } from './dispatcher';

// Bridge adapters
export { getLogicProBridge } from './adapters/LogicProBridge';
export { getChromeBridge } from './adapters/ChromeBridge';
export { getSystemBridge } from './adapters/SystemBridge';
