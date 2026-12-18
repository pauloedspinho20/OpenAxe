#!/usr/bin/env python3
"""
Exports a trained PyTorch guitar keypoint model to ONNX (`guitar_keypoints.onnx`)
for self-hosted WebGPU/WASM inference in OpenAxe (PRD §6.6, §8.1).

Input:  image   [1, 3, 256, 256] float32 normalized RGB
Output: points  [1, 11, 3]       float32 (x, y, confidence) in [0..1]
"""
import argparse
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Export guitar keypoint model to ONNX.")
    parser.add_argument("--checkpoint", type=Path, required=True, help="Path to .pt weights")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("apps/web/public/mediapipe/models/guitar_keypoints.onnx"),
        help="Destination ONNX file",
    )
    args = parser.parse_args()

    import torch  # type: ignore

    model = torch.jit.load(str(args.checkpoint), map_location="cpu")
    model.eval()
    dummy = torch.zeros(1, 3, 256, 256, dtype=torch.float32)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        dummy,
        str(args.out),
        opset_version=17,
        input_names=["image"],
        output_names=["points"],
        dynamic_axes=None,
    )
    print(f"Exported ONNX model to {args.out}")


if __name__ == "__main__":
    main()
