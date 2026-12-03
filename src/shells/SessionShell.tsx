import React from 'react';

interface SessionShellProps {
  workspace: React.ReactNode;
  timelineShell?: React.ReactNode;
  friendlyMode?: boolean;
  /** The big Download button shown in simple mode, so exporting never hides inside the editing tools. */
  downloadAction?: { onDownload: () => void; busy: boolean } | null;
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
  downloadAction = null,
  serviceTemplateBar = null,
}) => (
  <div className="w-full max-w-7xl space-y-6 relative z-10">
    {serviceTemplateBar ? (
      <section
        data-testid="service-template-bar"
        className="rounded-[2rem] border border-white/10 bg-[#12141a]/60 backdrop-blur-3xl shadow-[0_16px_40px_rgba(0,0,0,0.5),inset_0_1px_1px_rgba(255,255,255,0.05)] p-5 transition-all"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.2em] text-emerald-300">
              {friendlyMode ? 'Pick a result' : 'Service Templates (Instant Apply)'}
            </p>
            <p className="mt-1 text-sm text-slate-300">
              {friendlyMode
                ? 'Pick what you want below. We do the work, then you can listen and download.'
                : 'One-click deterministic macro chains for fast freelance delivery.'}
            </p>
          </div>
          {serviceTemplateBar.isBusy ? (
            <span className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Applying…</span>
          ) : null}
        </div>
        {friendlyMode ? (
          <div className="mt-5 grid gap-4 rounded-[1.5rem] border border-emerald-500/20 bg-[linear-gradient(135deg,rgba(16,185,129,0.05),rgba(52,211,153,0.02))] p-5 md:grid-cols-3 shadow-[inset_0_1px_2px_rgba(255,255,255,0.05)] backdrop-blur-xl">
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-400 font-bold">1. Pick a result</p>
              <p className="mt-1 text-sm text-slate-300 font-medium">Choose the one that fits your song.</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-400 font-bold">2. Listen</p>
              <p className="mt-1 text-sm text-slate-300 font-medium">Press Play. Use A/B to hear your original and the new sound.</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-400 font-bold">3. Download</p>
              <p className="mt-1 text-sm text-slate-300 font-medium">When it sounds right, press Download your song.</p>
            </div>
          </div>
        ) : null}
        <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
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
              className="rounded-2xl border border-white/5 bg-white/[0.03] p-4 text-left shadow-[0_4px_12px_rgba(0,0,0,0.2),inset_0_1px_1px_rgba(255,255,255,0.05)] transition-all hover:bg-white/[0.06] hover:scale-[1.02] hover:border-emerald-500/30 hover:shadow-[0_8px_24px_rgba(16,185,129,0.15)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100 group"
            >
              <p className="text-[10px] uppercase tracking-[0.16em] text-emerald-300">
                {friendlyMode
                  ? template.templateId === 'podcast-cleanup'
                    ? 'Spoken voice'
                    : template.templateId === 'pro-vocal-polish'
                      ? 'Vocal'
                      : template.templateId === 'master-loud'
                        ? 'Whole song · Loud'
                        : 'Whole song'
                  : template.category}
              </p>
              <p className="mt-1 text-sm font-semibold text-white">
                {friendlyMode
                  ? template.templateId === 'podcast-cleanup'
                    ? 'Clean up spoken voice'
                    : template.templateId === 'pro-vocal-polish'
                      ? 'Polish my vocal'
                      : template.templateId === 'master-loud'
                        ? 'Make it loud and radio-ready'
                        : 'Get it ready to release'
                  : template.name}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {friendlyMode
                  ? template.templateId === 'podcast-cleanup'
                    ? 'Best for podcasts, voice notes and talking.'
                    : template.templateId === 'pro-vocal-polish'
                      ? 'Best for rap and singing.'
                      : template.templateId === 'master-loud'
                        ? 'Loud like the songs on the radio. Safe for streaming.'
                        : 'Clear, balanced and ready for streaming.'
                  : template.summary}
              </p>
            </button>
          ))}
        </div>
      </section>
    ) : null}
    {workspace}
    {friendlyMode && downloadAction ? (
      <button
        type="button"
        data-testid="download-song"
        onClick={downloadAction.onDownload}
        disabled={downloadAction.busy}
        className="w-full rounded-2xl bg-gradient-to-b from-emerald-500 via-emerald-600 to-emerald-700 px-6 py-5 text-xl font-semibold tracking-tight text-white shadow-[0_8px_22px_-8px_rgba(16,185,129,0.45),inset_0_1px_0_rgba(255,255,255,0.28),inset_0_-2px_0_rgba(0,0,0,0.18)] transition-all duration-200 hover:from-emerald-400 hover:via-emerald-500 hover:to-emerald-600 active:scale-[0.99] disabled:opacity-50"
      >
        {downloadAction.busy ? 'Getting your song ready…' : 'Download your song'}
      </button>
    ) : null}
    {friendlyMode && timelineShell ? (
      <details className="group rounded-2xl border border-white/10 bg-white/[0.02] p-4">
        <summary className="cursor-pointer select-none text-sm font-semibold text-slate-300 hover:text-white">
          More editing tools (optional)
        </summary>
        <div className="mt-4">{timelineShell}</div>
      </details>
    ) : (
      timelineShell
    )}
  </div>
);

export default SessionShell;
