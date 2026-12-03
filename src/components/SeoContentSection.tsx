/**
 * SeoContentSection — Evergreen SEO content block rendered below the hero.
 *
 * Strategy:
 * - Explains local mastering and measurement concepts without delivery claims.
 * - Structured with H2/H3 headings, FAQ pairs, and platform comparison table.
 * - All text is crawlable (not hidden behind JS guards).
 * - Renders as a subtle dark section so it fits the visual language without
 *   cluttering the app experience.
 */
import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

const FAQS = [
  {
    q: 'How should I choose a loudness target?',
    a: 'Start with your creative intent and the destination you are delivering to. Echo Sound Lab exposes a session target and reports its local measurement, but current distributor and platform requirements must be verified at release time.',
  },
  {
    q: 'What is true-peak limiting and why does it matter?',
    a: 'Inter-sample peaks can exceed the level shown by individual digital samples. The browser path reports a 4x interpolated estimate and applies a safety gain when needed. It is useful for review, but it is not a certified true-peak measurement or platform-compliance certificate.',
  },
  {
    q: 'Does mastering in a browser sound as good as a studio?',
    a: 'A browser can run real DSP and local measurements, but the render still needs level-matched listening, translation checks, and artist approval. ESL does not present a browser render as identical to a commercial studio or as a replacement for those decisions.',
  },
  {
    q: 'Is stem separation free?',
    a: 'ESL can prepare an inferred stem session for review. Separation output is an estimate, not a replacement for original multitracks, so users should inspect artifacts, timing, and bleed before mixing.',
  },
  {
    q: 'What is tape saturation and does Echo Sound Lab have it?',
    a: 'Tape saturation emulates the way magnetic tape compresses and colors audio — adding warmth, harmonic richness, and a subtle HF rolloff that makes digital recordings feel more analog. Echo Sound Lab\'s tape saturation uses a Langevin sigmoid transfer function for the drive curve, Chebyshev polynomial synthesis for 2nd and 3rd harmonics, head-bump peaking at 80Hz, and optional wow-and-flutter LFO simulation. Six presets from Subtle Warmth to Full Hot Tape.',
  },
  {
    q: 'What is a sidechain compressor and when do I need one?',
    a: 'A sidechain compressor uses a separate trigger signal (the "sidechain") to control the gain reduction on your main audio. Common uses: music ducking under voiceover in radio/podcast production, kick-drum-triggered bass pumping in EDM, and rhythmic tremolo effects. Echo Sound Lab\'s sidechain compressor supports an external trigger file, RMS detection, lookahead (up to 10ms), soft-knee gain computation, and presets like EDM Pump, Radio Duck, and Kick-Bass Glue.',
  },
  {
    q: 'What is the difference between RMS and LUFS?',
    a: 'RMS (Root Mean Square) is a simple power average. LUFS (Loudness Units Full Scale) is frequency-weighted using the ITU-R BS.1770-4 standard — it models human hearing by boosting mids and cutting bass before measuring. LUFS is the industry standard for streaming platform compliance.',
  },
  {
    q: 'Can I master a whole album at once?',
    a: 'Album tools can prepare a sequence and candidate exports. Album approval still requires track order, gaps, transitions, loudness consistency, and delivery-format checks across the full sequence.',
  },
];

const DELIVERY_STARTING_POINTS = [
  { name: 'Conservative', lufs: '-16', peak: '-1.5', note: 'More headroom; validate against the destination.' },
  { name: 'Balanced',     lufs: '-14', peak: '-1.0', note: 'ESL default starting point; listening review required.' },
  { name: 'Forward',      lufs: '-12', peak: '-1.0', note: 'Denser candidate; inspect transient and codec behavior.' },
];

const HOW_IT_WORKS = [
  {
    step: '01',
    title: 'Upload any audio file',
    body: 'WAV, MP3, FLAC, AIFF, or OGG. The local master path decodes and processes source audio in the browser.',
  },
  {
    step: '02',
    title: 'Automation analyzes your track',
    body: 'Genre detection, LUFS metering, dynamic range analysis, and spectral balance comparison run automatically.',
  },
  {
    step: '03',
    title: 'Render a reviewable candidate',
    body: 'Use the editable local chain to create a candidate, then inspect loudness, estimated inter-sample peak, dynamics, and the A/B comparison before delivery.',
  },
  {
    step: '04',
    title: 'Export a delivery candidate',
    body: 'Export WAV or MP3 after the session passes its own listening and translation review. Confirm destination requirements separately.',
  },
];

function FaqItem({ q, a, key }: { q: string; a: string; key?: React.Key }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-white/[0.06] last:border-0">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between py-4 text-left gap-4 group"
        aria-expanded={open}
      >
        <span className="text-sm text-slate-300 group-hover:text-white transition-colors">{q}</span>
        <span className="flex-shrink-0 text-slate-600 group-hover:text-slate-400 transition-colors text-lg leading-none">
          {open ? '−' : '+'}
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: 'easeInOut' }}
            className="overflow-hidden"
          >
            <p className="pb-4 text-sm text-slate-500 leading-relaxed">{a}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export const SeoContentSection: React.FC = () => {
  return (
    <section
      className="w-full bg-slate-950/80 border-t border-white/[0.05] py-20 px-4"
      aria-label="About Echo Sound Lab — Free Online Mixing and Mastering Studio"
    >
      <div className="max-w-4xl mx-auto space-y-20">

        {/* How It Works */}
        <div>
          <h2 className="text-2xl font-bold text-white mb-2">How the Studio Works</h2>
          <p className="text-slate-500 text-sm mb-10">Professional mixing and mastering in your browser — no plugins, no account, no upload.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            {HOW_IT_WORKS.map(({ step, title, body }) => (
              <div key={step} className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-6 space-y-2">
                <span className="text-xs font-mono text-cyan-600 tracking-widest">{step}</span>
                <h3 className="text-sm font-semibold text-white">{title}</h3>
                <p className="text-xs text-slate-500 leading-relaxed">{body}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Delivery starting points */}
        <div>
          <h2 className="text-2xl font-bold text-white mb-2">Delivery Starting Points</h2>
          <p className="text-slate-500 text-sm mb-8">
            These are creative starting points for a session, not current distribution-platform specifications.
          </p>
          <div className="rounded-2xl border border-white/[0.06] overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/[0.06] bg-white/[0.02]">
                  <th className="text-left px-4 py-3 text-xs text-slate-500 font-medium">Intent</th>
                  <th className="text-left px-4 py-3 text-xs text-slate-500 font-medium">Target LUFS</th>
                  <th className="text-left px-4 py-3 text-xs text-slate-500 font-medium">Est. Peak Ceiling</th>
                  <th className="text-left px-4 py-3 text-xs text-slate-500 font-medium hidden sm:table-cell">Review Note</th>
                </tr>
              </thead>
              <tbody>
                {DELIVERY_STARTING_POINTS.map(({ name, lufs, peak, note }) => (
                  <tr key={name} className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.02] transition-colors">
                    <td className="px-4 py-3 text-white font-medium">{name}</td>
                    <td className="px-4 py-3 font-mono text-cyan-400">{lufs} LUFS</td>
                    <td className="px-4 py-3 font-mono text-slate-400">{peak} dBFS est.</td>
                    <td className="px-4 py-3 text-slate-600 text-xs hidden sm:table-cell">{note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-700 mt-3">
            ESL can create a measured candidate for the selected session target. It does not certify compliance for any destination.
          </p>
        </div>

        {/* Features Deep-Dive */}
        <div>
          <h2 className="text-2xl font-bold text-white mb-2">Local Tools With Explicit Review</h2>
          <p className="text-slate-500 text-sm mb-8">
            Echo Sound Lab exposes local DSP, session measurements, and manual controls. It does not replace listening or delivery validation.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            {[
              ['LUFS Metering', 'ITU-R BS.1770-4 K-weighted measurement with absolute and relative gating. Loudness Range (LRA) via 3-second short-term blocks.'],
              ['Inter-Sample Safety', 'A 4x Catmull-Rom estimate informs local headroom protection. It is not certified true-peak metering.'],
              ['Genre-Adaptive EQ', 'Bass boost, air shelf, and mid-cut magnitudes tuned per genre. 9 curves: Hip-Hop, Trap, Pop, R&B, Rock, EDM, Jazz, Classical, Lo-Fi.'],
              ['Dynamic Control', 'The browser chain uses envelope-guided tonal control as a starting point. Review its effect against the source before committing.'],
              ['Multiband Compression', 'Linkwitz-Riley 4th-order crossovers (cascaded 2nd-order Butterworth) for flat summed response. 3-band with independent ratio/attack/release.'],
              ['M/S Stereo Imaging', 'Mid/side encode → independent processing → decode. Width control, mono-compatible low end below 200 Hz.'],
              ['Vocal Pitch Analysis', 'YIN-inspired CMND autocorrelation with parabolic sub-sample refinement. Note histogram, CSV export.'],
              ['Spectral Balance', '7-band octave analysis vs genre target curves. EQ suggestion engine with dB estimates.'],
              ['Harmonic Color', 'Optional saturation can add color. It should be judged through level-matched listening, not a score alone.'],
            ].map(([title, desc]) => (
              <div key={title} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4 space-y-1.5">
                <h3 className="text-white font-semibold">{title}</h3>
                <p className="text-slate-600 leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>

        {/* FAQ */}
        <div>
          <h2 className="text-2xl font-bold text-white mb-2">Frequently Asked Questions</h2>
          <p className="text-slate-500 text-sm mb-8">Everything you need to know about online audio mastering.</p>
          <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] px-6 divide-y divide-white/[0.04]">
            {FAQS.map(({ q, a }) => (
              <FaqItem key={q} q={q} a={a} />
            ))}
          </div>
        </div>

        {/* Bottom CTA */}
        <div className="text-center py-8 space-y-3">
          <h2 className="text-xl font-bold text-white">Ready to master your track?</h2>
          <p className="text-slate-500 text-sm">Free. Instant. No account required. Works in Chrome, Firefox, Safari, and Edge.</p>
        </div>

      </div>
    </section>
  );
};
