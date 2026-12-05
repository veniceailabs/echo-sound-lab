/**
 * Capability ACC Modal
 *
 * Display active consent checkpoint.
 * Single-purpose: show challenge, collect response, submit.
 *
 * Non-escalating rules:
 * - No urgency language (no "hurry", "soon", "limited time")
 * - Dismissible at any time (closes modal, halts action)
 * - No auto-resume
 * - No retry counting or nagging
 * - Clear: what action, why it needs confirmation, what happens on deny
 */

import React, { useState } from 'react';
import {PackSharedModal} from './packEntry/PackShared';
import {PackHeading} from './packEntry/PackEntry';
import type { ConfirmationToken } from '../services/capabilityAccBridge';

export interface CapabilityACCModalProps {
  isOpen: boolean;
  token: ConfirmationToken | null;
  reason: string;
  onConfirm: (response: string) => Promise<void>;
  onDismiss: () => void;
  isLoading?: boolean;
  packDesign?: boolean;
}

export function CapabilityACCModal({
  isOpen,
  token,
  reason,
  onConfirm,
  onDismiss,
  isLoading = false,
  packDesign = false
}: CapabilityACCModalProps) {
  const [response, setResponse] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!isOpen || !token) {
    return null;
  }

  const handleSubmit = async () => {
    if (!response.trim()) {
      setError('Response required');
      return;
    }

    try {
      setError(null);
      await onConfirm(response);
      setResponse('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDismiss = () => {
    setResponse('');
    setError(null);
    onDismiss();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !isLoading) {
      handleSubmit();
    }
    if (e.key === 'Escape') {
      handleDismiss();
    }
  };

  if(packDesign)return <div className="esl-pack-share-root"><PackSharedModal id="G24" title="Review this action" onClose={()=>{if(!isLoading)handleDismiss();}}>
    <PackHeading eyebrow="APPROVAL REQUIRED" title="Review this action" subtitle={reason}/>
    <section className="esl-pack-mix-panel esl-pack-share-card">
      <h2>Confirmation challenge</h2><p>{token.challenge_payload}</p>
      <label className="esl-pack-share-field"><span>Enter response</span><input value={response} onChange={e=>setResponse(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!isLoading&&!error){e.preventDefault();void handleSubmit();}}} disabled={isLoading||Boolean(error)} autoComplete="off"/></label>
      {error&&<p role="alert">{error} Cancel and request the action again for a new one-use challenge.</p>}
      <p>Cancel stops the action. It will not automatically resume.</p>
    </section>
    <div className="esl-pack-share-actions"><button type="button" className="esl-pack-secondary" disabled={isLoading} onClick={handleDismiss}>Cancel action</button><button type="button" className="esl-pack-primary" disabled={isLoading||Boolean(error)||!response.trim()} onClick={()=>void handleSubmit()}>{isLoading?'Verifying…':'Confirm action'}</button></div>
  </PackSharedModal></div>;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-stretch sm:items-center justify-center z-[120] p-0 sm:p-4">
      <div className="bg-white rounded-none sm:rounded-lg shadow-lg w-full h-[100dvh] sm:h-auto sm:max-w-md p-6 overflow-y-auto pt-[calc(18px+var(--esl-safe-top))] sm:pt-6 pb-[calc(18px+var(--esl-safe-bottom))] sm:pb-6">
        {/* Header */}
        <h2 className="text-lg font-semibold text-gray-900 mb-2">
          Confirmation Required
        </h2>

        {/* Reason */}
        <p className="text-sm text-gray-600 mb-4">
          {reason}
        </p>

        {/* Challenge */}
        <div className="bg-gray-50 border border-gray-200 rounded p-4 mb-4">
          <p className="text-xs uppercase tracking-wide text-gray-500 mb-2">Challenge</p>
          <p className="font-mono text-sm text-gray-900 break-words">
            {token.challenge_payload}
          </p>
        </div>

        {/* Input */}
        <div className="mb-4">
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Enter response
          </label>
          <input
            type="text"
            value={response}
            onChange={(e) => setResponse(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type here..."
            disabled={isLoading}
            autoFocus
            className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 disabled:bg-gray-50 disabled:cursor-not-allowed"
          />
        </div>

        {/* Error */}
        {error && (
          <div className="bg-red-50 border border-red-200 rounded p-3 mb-4">
            <p className="text-sm text-red-700">{error}</p>
          </div>
        )}

        {/* Info */}
        <p className="text-xs text-gray-500 mb-6">
          You can dismiss this modal at any time. The action will be halted.
        </p>

        {/* Buttons */}
        <div className="flex gap-3">
          <button
            onClick={handleDismiss}
            disabled={isLoading}
            className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Dismiss
          </button>
          <button
            onClick={handleSubmit}
            disabled={isLoading || !response.trim()}
            className="flex-1 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
          >
            {isLoading ? 'Verifying...' : 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default CapabilityACCModal;
