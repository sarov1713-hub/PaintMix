"""JSON stdin/stdout worker for the Express API."""

import json
import sys
import warnings


def run():
    import joblib
    import pandas as pd
    from sklearn.exceptions import InconsistentVersionWarning

    from process import FEATURES, MODEL, compare, simulate

    if not MODEL.is_file():
        return {"ok": False, "code": "missing_model"}
    with warnings.catch_warnings():
        warnings.simplefilter("error", InconsistentVersionWarning)
        artifact = joblib.load(MODEL)
    model, metrics = artifact["model"], artifact["metrics"]
    request = json.load(sys.stdin)
    action = request["action"]

    def predict(states):
        return model.predict(pd.DataFrame(states, columns=FEATURES)).tolist()

    if action == "status":
        data = {"ready": True, "algorithm": metrics["algorithm"]}
    elif action == "metrics":
        data = metrics
    elif action == "predict":
        state, goal = request["state"], request["goal"]
        prediction = predict([state])[0]
        data = {
            "viscosity": prediction,
            "range": [goal["minViscosity"], goal["maxViscosity"]],
            "inRange": goal["minViscosity"] <= prediction <= goal["maxViscosity"],
            "metrics": {k: metrics[k] for k in ("mae", "rmse", "r2", "testRows")},
            "outOfTrainingRange": [
                {"feature": key, "value": state[key], "range": [low, high]}
                for key, (low, high) in metrics["trainingRanges"].items()
                if not low <= state[key] <= high
            ],
        }
    else:
        experiment = {"simulate": simulate, "compare": compare}[action]
        data = experiment(request["state"], request["goal"], predict)
    return {"ok": True, "data": data}


if __name__ == "__main__":
    try:
        result = run()
    except ImportError as error:
        print(error, file=sys.stderr)
        result = {"ok": False, "code": "missing_dependencies"}
    except Exception as error:
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        result = {"ok": False, "code": "model_error"}
    print(json.dumps(result, allow_nan=False))
