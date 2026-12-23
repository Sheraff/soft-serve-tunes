"""Makes encoder.onnx, the main part of the model that listens, from Essentia's MAEST.

    pip install onnx onnxruntime
    curl -O https://essentia.upf.edu/models/feature-extractors/maest/discogs-maest-30s-pw-2.onnx
    python build_encoder.py discogs-maest-30s-pw-2.onnx model/audio-features/encoder.onnx

Only the layers up to the last one we read are kept, and their weights are
stored as int8: 63 MB instead of 348, 3 times faster, same accuracy.

The other part, edges.onnx, is Essentia's Discogs-EffNet as it is:

    curl -o model/audio-features/edges.onnx https://essentia.upf.edu/models/feature-extractors/discogs-effnet/discogs-effnet-bsdynamic-1.onnx

Both originals are by the Music Technology Group of Universitat Pompeu Fabra
(https://essentia.upf.edu/models.html), for non-commercial use only. Their
license file is ambiguous about sharing modified copies, so keep the result
private: not in this repository, nor in the image.
"""
import os
import sys
import tempfile
from pathlib import Path

# onnxruntime sends usage data to Microsoft, unless this is set before it loads
os.environ["ORT_DISABLE_TELEMETRY"] = "1"

import onnx  # noqa: E402
from onnxruntime.quantization import QuantType, quantize_dynamic  # noqa: E402

LAYERS = (4, 5, 6, 7)

source, target = sys.argv[1:]
Path(target).parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as folder:
    trimmed = f"{folder}/trimmed.onnx"
    onnx.utils.extract_model(source, trimmed, ["melspectrogram"], [f"layer_{layer:02d}_embeddings" for layer in LAYERS])
    quantize_dynamic(trimmed, target, weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=["MatMul", "Gemm"])
print(target, f"{Path(target).stat().st_size / 1e6:.0f} MB")
