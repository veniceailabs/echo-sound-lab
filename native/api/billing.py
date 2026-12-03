from __future__ import annotations

import os
from typing import Any, Dict, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, Field

from engine.session_manager import SessionManager

try:
    import stripe
except Exception:  # pragma: no cover - dependency may be absent in dev
    stripe = None  # type: ignore


router = APIRouter(prefix="/api/v1/billing", tags=["billing"])
SESSION_MANAGER = SessionManager()


class CheckoutRequest(BaseModel):
    job_id: str = Field(..., min_length=1)
    tier_price_id: str = Field(..., min_length=1)
    success_url: Optional[str] = None
    cancel_url: Optional[str] = None


def _stripe_client_ready() -> None:
    if stripe is None:
        raise HTTPException(status_code=503, detail="Stripe SDK is not installed")
    secret_key = os.getenv("STRIPE_SECRET_KEY")
    if not secret_key:
        raise HTTPException(status_code=503, detail="STRIPE_SECRET_KEY is not configured")
    stripe.api_key = secret_key


@router.post("/checkout")
def create_checkout(request: CheckoutRequest) -> Dict[str, Any]:
    _stripe_client_ready()
    base_success = os.getenv("ESL_CHECKOUT_SUCCESS_URL", "https://echo-sound-lab.vercel.app/checkout/success")
    base_cancel = os.getenv("ESL_CHECKOUT_CANCEL_URL", "https://echo-sound-lab.vercel.app/checkout/cancel")

    try:
        checkout_session = stripe.checkout.Session.create(
            mode="payment",
            line_items=[{"price": request.tier_price_id, "quantity": 1}],
            success_url=request.success_url or f"{base_success}?job_id={request.job_id}",
            cancel_url=request.cancel_url or f"{base_cancel}?job_id={request.job_id}",
            metadata={"job_id": request.job_id},
        )
        SESSION_MANAGER.attach_checkout_session(request.job_id, checkout_session.id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Stripe checkout failed: {exc}") from exc

    return {
        "job_id": request.job_id,
        "checkout_session_id": checkout_session.id,
        "checkout_url": checkout_session.url,
    }


@router.post("/webhook")
async def stripe_webhook(
    request: Request,
    stripe_signature: Optional[str] = Header(default=None, alias="Stripe-Signature"),
) -> Dict[str, Any]:
    _stripe_client_ready()
    webhook_secret = os.getenv("STRIPE_WEBHOOK_SECRET")
    if not webhook_secret:
        raise HTTPException(status_code=503, detail="STRIPE_WEBHOOK_SECRET is not configured")
    if not stripe_signature:
        raise HTTPException(status_code=400, detail="Missing Stripe-Signature header")

    payload = await request.body()
    try:
        event = stripe.Webhook.construct_event(payload, stripe_signature, webhook_secret)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid Stripe webhook: {exc}") from exc

    if event["type"] == "checkout.session.completed":
        checkout_session = event["data"]["object"]
        job_id = (checkout_session.get("metadata") or {}).get("job_id")
        if job_id:
            SESSION_MANAGER.set_payment_status(job_id, "paid")

    return {"received": True, "event_type": event["type"]}
