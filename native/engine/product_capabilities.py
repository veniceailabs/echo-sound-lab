from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Dict, List


@dataclass(frozen=True)
class ProductCapability:
    id: str
    label: str
    category: str
    status: str
    proof: str
    next_gate: str


CAPABILITIES: List[ProductCapability] = [
    ProductCapability("proof_layer", "Before/after proof layer", "proof", "api_ready", "Proof report endpoint generates user-facing deltas.", "Attach PDF/visual export."),
    ProductCapability("ab_playback", "Level-matched A/B playback", "proof", "frontend_existing", "Frontend has A/B controls and comparison panels.", "Guarantee clickless switching everywhere."),
    ProductCapability("premium_upload", "Premium upload flow", "conversion", "frontend_existing", "Upload card and copy exist in web app.", "Add demo audio path and upload time estimate."),
    ProductCapability("single_product_mode", "One obvious product path", "conversion", "partial", "Single Track mode is default.", "Hide secondary surfaces until needed."),
    ProductCapability("buyer_presets", "Buyer-facing sound targets", "conversion", "partial", "Engineer styles exist.", "Map all internal profiles to emotional outcome labels."),
    ProductCapability("engine_status", "Online/offline engine status", "reliability", "api_ready", "Health endpoints expose core availability.", "Add queue ETA and device routing."),
    ProductCapability("client_intake", "Fiverr client intake", "business", "partial", "Admin queue and isolated jobs exist.", "Add public intake form and client confirmation page."),
    ProductCapability("revisions", "Revision management", "business", "api_ready", "Revision endpoints persist client change requests.", "Wire client approval UI."),
    ProductCapability("premium_export_zip", "Premium export package", "business", "partial", "Distro packager creates ZIP with audio and notes.", "Add PDF report and changelog."),
    ProductCapability("admin_actions", "Admin workflow actions", "business", "partial", "Admin queue dashboard exists.", "Add rerun/package/deliver buttons."),
    ProductCapability("production_auth", "Production-grade admin protection", "security", "partial", "Admin token check is supported server-side.", "Move to full owner auth and RBAC."),
    ProductCapability("upload_security", "Upload validation hardening", "security", "api_ready", "ffprobe validation endpoint rejects unsafe files.", "Apply validation to every upload path."),
    ProductCapability("render_gates", "DSP confidence gates", "safety", "partial", "ActionAuthority bounds unsafe DSP moves.", "Add post-render harshness/pumping gates."),
    ProductCapability("vocal_intelligence", "Vocal intelligence moat", "audio", "partial", "Vocal sidechain and vocal bus processing exist.", "Add vocal pocket score to proof report."),
    ProductCapability("reference_matching_ui", "Reference matching visible to users", "proof", "partial", "Reference matcher exists in backend/frontend.", "Expose target match breakdown."),
    ProductCapability("benchmark_matrix", "Real audio benchmark matrix", "qa", "partial", "Benchmark scripts exist.", "Run multiple authentic genre fixtures."),
    ProductCapability("demo_assets", "Public demo assets", "conversion", "partial", "Vercel frontend is live.", "Add curated before/after player assets."),
    ProductCapability("killer_cta", "One killer CTA", "conversion", "partial", "Upload is the primary card.", "Remove visual competition around first action."),
    ProductCapability("mode_clarity", "Friendly/advanced mode clarity", "ux", "partial", "Friendly mode exists.", "Rename to Guide Me / Full Control."),
    ProductCapability("timeline_editing", "Timeline and editing depth", "daw", "partial", "Timeline shell and AlbumStudio exist.", "Hard QA region edit reliability."),
    ProductCapability("plugin_ecosystem", "Plugin ecosystem", "daw", "partial", "Plugin rack/WAM surfaces exist.", "Add crash isolation and preset chain saves."),
    ProductCapability("hardware_io", "Hardware I/O confidence", "daw", "partial", "Audio device and hardware panels exist.", "Add calibration wizard."),
    ProductCapability("session_trust", "Full session trust", "reliability", "api_ready", "SQLite WAL ghost save and browser session storage exist.", "Version every persisted schema."),
    ProductCapability("mobile_approval", "Mobile approval mode", "business", "partial", "Responsive app exists.", "Build compact approve/revision/download flow."),
    ProductCapability("pricing_clarity", "Pricing clarity", "business", "partial", "Stripe hooks and pricing pages exist.", "Finalize public tiers."),
    ProductCapability("conservative_trust_copy", "Conservative trust copy", "trust", "partial", "SEO and landing copy exist.", "Audit all overclaims."),
    ProductCapability("premium_errors", "Premium error handling", "reliability", "partial", "API raises structured HTTP errors.", "Map errors to user-facing recovery copy."),
    ProductCapability("queue_feedback", "Public queue feedback", "reliability", "api_ready", "Admin queue and job status endpoints exist.", "Expose user queue ETA."),
    ProductCapability("owner_priority", "Owner always works", "reliability", "partial", "Owner mode exists in worker payloads.", "Add owner-priority scheduler."),
    ProductCapability("conversion_analytics", "Conversion analytics", "growth", "api_ready", "Analytics endpoint records funnel events.", "Add dashboard charts."),
    ProductCapability("app_polish", "App-of-the-year polish", "ux", "partial", "Live UI improvements deployed.", "Run visual regression and console cleanup."),
    ProductCapability("product_os_roadmap", "Unified Product OS roadmap", "strategy", "api_ready", "This registry exposes the full 32-feature system.", "Continuously enforce gates in CI."),
]


def list_capabilities() -> List[Dict[str, str]]:
    return [asdict(item) for item in CAPABILITIES]


def score_capabilities() -> Dict[str, float | int]:
    weights = {"api_ready": 1.0, "frontend_existing": 0.8, "partial": 0.55, "planned": 0.0}
    total = len(CAPABILITIES)
    score = sum(weights.get(item.status, 0.0) for item in CAPABILITIES)
    return {
        "total_capabilities": total,
        "implemented_weighted": round(score, 2),
        "implementation_progress_percent": round((score / total) * 100.0, 1),
        "market_ready": False,
        "release_stage": "pre_market",
    }
