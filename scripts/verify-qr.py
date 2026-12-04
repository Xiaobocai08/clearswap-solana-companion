"""Independently decode the actual desktop and mobile checkout captures. Requires OpenCV."""
import json
import os
from decimal import Decimal, ROUND_CEILING
from pathlib import Path
from urllib.parse import quote, urlencode

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
import cv2

cv2.setNumThreads(1)
root = Path(__file__).resolve().parents[1]
snapshot = json.loads((root / "data/verified_consumer_snapshot.json").read_text(encoding="utf-8"))
eur_rate = Decimal(str(snapshot["prices"]["response"]["usd-coin"]["eur"]))
quantity = (Decimal("6.50") / eur_rate).quantize(Decimal("0.000001"), rounding=ROUND_CEILING)
quantity = format(quantity, "f").rstrip("0").rstrip(".")
recipient = "mvines9iiHiQTysrwkJjGf2gb9Ex9jXJX8ns3qwf2kN"
params = {
    "amount": quantity,
    "spl-token": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "label": "ClearSwap",
    "message": "Specialty pour-over coffee",
}
expected = "solana:" + recipient + "?" + urlencode(params, quote_via=quote)
detector = cv2.QRCodeDetector()
for name in ("payment-qr.png", "mobile-payment.png", "desktop-checkout.png"):
    image = cv2.imread(str(root / "output/playwright" / name))
    if image is None:
        raise SystemExit("Missing capture " + name)
    value, _, _ = detector.detectAndDecode(image)
    if value != expected:
        raise SystemExit(name + " did not decode to the expected payment request")
    print(f"{name} decoded the {len(value)}-character payment URI")
