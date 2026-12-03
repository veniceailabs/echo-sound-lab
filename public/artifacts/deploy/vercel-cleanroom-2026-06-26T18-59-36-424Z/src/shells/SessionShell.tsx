import React from 'react';

interface SessionShellProps {
  workspace: React.ReactNode;
  timelineShell?: React.ReactNode;
  friendlyMode?: boolean;
  serviceTemplateBar?: {
    templates: Array<{
      templateId: string;
      name: string;
      category: string;
      summary: string;
    }>;
    isBusy?: boolean;
    onApplyTemplate: (templateId: string) => void | Promise<void>;
  } | null;
}

const SessionShell: React.FC<SessionShellProps> = ({
  workspace,
  timelineShell,
  friendlyMode = false,
  serviceTemplateBar = null,
}) => (
  <div className="w-full max-w-7xl space-y-4 relative z-10">
    {serviceTemplateBar ? (
      <section
        data-testid="service-template-bar"
        className="rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.08] to-white/[0.03] backdrop-blur-xl p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.2em] text-emerald-300">
              {friendlyMode ? 'Start Here' : 'Service Templates (Instant Apply)'}
            </p>
            <p className="mt-1 text-sm text-slate-300">
              {friendlyMode
                ? 'Choose one option below. Echo Sound Lab will do the setup, then you can press play, compare, and export.'
                : 'One-click deterministic macro chains for fast freelance delivery.'}
            </p>
          </div>
          {serviceTemplateBar.isBusy ? (
            <span className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Applying…</span>
          ) : null}
        </div>
        {friendlyMode ? (
          <div className="mt-4 grid gap-3 rounded-2xl border border-emerald-400/20 bg-emerald-500/5 p-4 md:grid-cols-3">
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-300">1. Pick a goal</p>
              <p className="mt-1 text-sm text-slate-300">Start with the option that matches what you want this audio to do.</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-300">2. Listen back</p>
              <p className="mt-1 text-sm text-slate-300">Use Play and A/B to hear the before and after without guessing.</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-300">3. Export</p>
              <p className="mt-1 text-sm text-slate-300">When it sounds right, export a WAV. No advanced studio knowledge required.</p>
            </div>
          </div>
        ) : null}
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          {serviceTemplateBar.templates.map((template) => (
            <button
              key={template.templateId}
              data-testid={`service-template-${template.templateId}`}
              type="button"
              onClick={() => {
                void serviceTemplateBar.onApplyTemplate(template.templateId);
              }}
              disabled={serviceTemplateBar.isBusy}
              title={template.summary}
              className="rounded-xl border border-emerald-400/25 bg-emerald-500/10 p-3 text-left transition-colors hover:bg-emerald-500/15 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <p className="text-[10px] uppercase tracking-[0.16em] text-emerald-300">
                {friendlyMode
                  ? template.templateId === 'podcast-cleanup'
                    ? 'Voice / Podcast'
                    : template.templateId === 'pro-vocal-polish'
                      ? 'Song Vocal'
                      : 'Whole Track'
                  : template.category}
              </p>
              <p className="mt-1 text-sm font-semibold text-white">
                {friendlyMode
                  ? template.templateId === 'podcast-cleanup'
                    ? 'Clean up spoken voice'
                    : template.templateId === 'pro-vocal-polish'
                      ? 'Polish my vocal'
                      : 'Make this track release-ready'
                  : template.name}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {friendlyMode
                  ? template.templateId === 'podcast-cleanup'
                    ? 'Best for podcasts, voice notes, and dialogue.'
                    : template.templateId === 'pro-vocal-polish'
                      ? 'Best for rap, singing, and melodic vocals.'
                      : 'Best for loudness, glue, and final polish.'
                  : template.summary}
              </p>
            </button>
          ))}
        </div>
      </section>
    ) : null}
    {workspace}
    {timelineShell}
  </div>
);

export default SessionShell;
