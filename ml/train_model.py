"""Train a fixed Random Forest and evaluate it on a held-out test split."""

import json
import tempfile

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error, r2_score, root_mean_squared_error
from sklearn.model_selection import train_test_split

from process import DATASET, FEATURES, LIMITS, MODEL, SEED, TARGET


def train():
    frame = pd.read_csv(DATASET)
    if list(frame.columns) != [*FEATURES, TARGET] or len(frame) < 500:
        raise ValueError("Expected at least 500 rows and the documented CSV columns.")
    if not all(pd.api.types.is_numeric_dtype(frame[column]) for column in frame):
        raise ValueError("All columns must contain numbers.")
    if not np.isfinite(frame.to_numpy()).all():
        raise ValueError("Dataset contains missing or non-finite values.")
    if frame.duplicated(FEATURES).any() or (frame[TARGET] <= 0).any():
        raise ValueError("Expected unique feature rows and positive viscosities.")
    for feature, (low, high) in LIMITS.items():
        if not frame[feature].between(low, high).all():
            raise ValueError(f"{feature} exceeds the documented limits.")

    analysis = frame.describe().loc[["min", "mean", "max", "std"]].to_dict()
    training, testing = train_test_split(frame, test_size=0.2, random_state=SEED)
    forest = RandomForestRegressor(n_estimators=120, min_samples_leaf=4, random_state=SEED)
    forest.fit(training[FEATURES], training[TARGET])
    actual = testing[TARGET]
    predicted = forest.predict(testing[FEATURES])
    metrics = {
        "algorithm": "Random Forest Regressor",
        "rows": len(frame), "trainRows": len(training), "testRows": len(testing),
        "mae": mean_absolute_error(actual, predicted),
        "rmse": root_mean_squared_error(actual, predicted),
        "r2": r2_score(actual, predicted),
        "analysis": analysis,
        "trainingRanges": {name: [training[name].min(), training[name].max()] for name in FEATURES},
        "testResults": [
            {"actual": y, "predicted": yhat, "error": yhat - y}
            for y, yhat in zip(actual, predicted)
        ],
    }
    # Publish the model and its matching evaluation together, atomically.
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=MODEL.parent, suffix=".pending", delete=False) as handle:
        pending = MODEL.parent / handle.name
    try:
        joblib.dump({"model": forest, "metrics": metrics}, pending, compress=3)
        pending.replace(MODEL)
    finally:
        pending.unlink(missing_ok=True)
    print(json.dumps({k: metrics[k] for k in ("rows", "trainRows", "testRows", "mae", "rmse", "r2")}, indent=2))


if __name__ == "__main__":
    train()
