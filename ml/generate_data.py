"""Generate 6,000 independent synthetic snapshots with seeded 2% noise."""

import numpy as np
import pandas as pd

from process import DATASET, LIMITS, SEED, TARGET, viscosity


def generate():
    rng = np.random.default_rng(SEED)
    frame = pd.DataFrame({name: rng.uniform(lo, hi, 6000)
                          for name, (lo, hi) in LIMITS.items()})
    frame[TARGET] = viscosity(**frame) * (1 + rng.normal(0, 0.02, len(frame)))
    DATASET.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(DATASET, index=False, float_format="%.6f", lineterminator="\n")
    print(f"Generated {len(frame)} synthetic rows: {DATASET.name}")


if __name__ == "__main__":
    generate()
