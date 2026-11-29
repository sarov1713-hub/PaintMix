"""Shared synthetic viscosity law and numerical batch simulator."""

import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
DATASET = ROOT / "data" / "viscosity_dataset.csv"
MODEL = ROOT / "models" / "viscosity_model.joblib"
LIMITS = json.loads((ROOT / "limits.json").read_text(encoding="utf-8"))
FEATURES = list(LIMITS)
TARGET = "viscosity"
SEED = 42

AMBIENT = 20.0  # °C
HEAT_CAPACITY = 100 * 1800  # kg × J/(kg·K)
HEAT_LOSS = 90  # W/K
TEMPERATURE_TOLERANCE = 2  # °C
TRADITIONAL_TEMPERATURE = 30  # °C
TRADITIONAL_END = 12  # min from start


def viscosity(temperature, speed, time, concentration):
    """Apparent viscosity in mPa·s for one synthetic recipe family."""
    return (
        1000
        * np.exp(0.049 * (concentration - 45) - 0.027 * (temperature - 30))
        * (speed / 300) ** -0.22
        * (0.75 + 0.25 * np.exp(-time / 6))
    )


def thermal_trajectory(initial, setting, speed, end):
    """Explicit Euler with steps of at most 15 s, time returned in minutes."""
    temperature = initial["temperature"]
    time = initial["time"]
    energy = 0.0
    trace = [{"time": time, "temperature": temperature}]
    mixing_power = 800 * (speed / 500) ** 2  # W
    while time < end:
        step = min(0.25, end - time)
        # Feedforward offsets passive loss and mixing heat at the setpoint.
        demand = (650 * (setting - temperature) + HEAT_LOSS * (setting - AMBIENT)
                  - mixing_power)
        thermal_power = max(-4000, min(4000, demand))
        heating = max(thermal_power, 0) + mixing_power
        losses = HEAT_LOSS * (temperature - AMBIENT) + max(-thermal_power, 0)
        seconds = step * 60
        temperature += (heating - losses) * seconds / HEAT_CAPACITY
        energy += (mixing_power + abs(thermal_power)) * seconds / 3_600_000
        time = min(end, time + step)
        trace.append({"time": time, "temperature": temperature})
    return trace, energy


def virtual_sensor(state, bias):
    return float(viscosity(**state) * bias)


def mode(initial, setpoint, speed, end):
    trace, energy = thermal_trajectory(initial, setpoint, speed, end)
    final = {
        "temperature": trace[-1]["temperature"], "speed": speed,
        "time": end, "concentration": initial["concentration"],
    }
    return {"setpoint": setpoint, "final": final, "energy": energy, "trace": trace}


def distance(value, low, high):
    return max(low - value, value - high, 0)


def evaluate(initial, run, goal, bias, predicted):
    trace = [
        {**point, "viscosity": virtual_sensor({**run["final"], **point} if i else initial, bias)}
        for i, point in enumerate(run["trace"])
    ]
    final = trace[-1]
    low, high = goal["minViscosity"], goal["maxViscosity"]
    target = goal["targetTemperature"]
    reached = next((
        p["time"] - initial["time"] for p in trace
        if low <= p["viscosity"] <= high
        and abs(p["temperature"] - target) <= TEMPERATURE_TOLERANCE
    ), None)
    return {
        **run, "trace": trace, "predicted": predicted, "viscosity": final["viscosity"],
        "predictionError": abs(predicted - final["viscosity"]),
        "temperatureError": abs(final["temperature"] - target),
        "minutesToGoal": reached, "success": low <= final["viscosity"] <= high,
    }


def simulate(initial, goal, predict):
    # Fixed recipe-specific variation emulates unmeasured batch properties.
    bias = 1 + 0.08 * np.sin(initial["concentration"] / 6 + initial["temperature"] / 8)
    current_viscosity = virtual_sensor(initial, bias)
    fixed_end = max(initial["time"], TRADITIONAL_END)
    baseline = mode(initial, TRADITIONAL_TEMPERATURE, initial["speed"], fixed_end)
    candidates = [baseline]
    if initial["time"] < LIMITS["time"][1]:
        candidates.append(mode(initial, initial["temperature"], initial["speed"], initial["time"]))
        settings = sorted({*range(20, 61, 4), goal["targetTemperature"]})
        speeds = sorted({*range(100, 501, 50), initial["speed"]})
        ends = sorted({t for t in [*range(2, 21, 2), initial["time"] + 1] if initial["time"] < t <= 20})
        candidates.extend(mode(initial, setting, speed, end)
                          for setting in settings for speed in speeds for end in ends)
    current_prediction, *raw_predictions = predict([initial, *(run["final"] for run in candidates)])
    # Use the same initial sensor correction when scoring either mode's forecast.
    correction = max(0.9, min(1.1, current_viscosity / current_prediction))
    predictions = [value * correction for value in raw_predictions]
    low, high = goal["minViscosity"], goal["maxViscosity"]
    target = goal["targetTemperature"]

    def score(index):
        run = candidates[index]
        viscosity_gap = distance(predictions[index], low, high)
        temperature_gap = distance(run["final"]["temperature"], target - TEMPERATURE_TOLERANCE,
                                   target + TEMPERATURE_TOLERANCE)
        return (
            viscosity_gap > 0 or temperature_gap > 0,
            viscosity_gap / 100 + temperature_gap / TEMPERATURE_TOLERANCE,
            run["energy"], run["final"]["time"],
        )

    best = min(range(len(candidates)), key=score)
    return {
        "initial": {**initial, "viscosity": current_viscosity,
                    "predicted": current_prediction},
        "goal": {**goal, "temperatureTolerance": TEMPERATURE_TOLERANCE},
        "sensorCorrection": correction,
        "candidateCount": len(candidates),
        "predictedFeasible": not score(best)[0],
        "intelligent": evaluate(initial, candidates[best], goal, bias, predictions[best]),
        "traditional": evaluate(initial, baseline, goal, bias, predictions[0]),
    }


def compare(initial, goal, predict):
    # Deduplicate clipped boundary scenarios and preserve the user's base case.
    pairs = dict.fromkeys(
        (float(np.clip(initial["temperature"] + dt, *LIMITS["temperature"])),
         float(np.clip(initial["concentration"] + dc, *LIMITS["concentration"])))
        for dt in (0, -3, 3) for dc in (0, -5, 5)
    )
    cases = [simulate({**initial, "temperature": temperature, "concentration": concentration},
                      goal, predict) for temperature, concentration in pairs]
    summary = {}
    for method in ("traditional", "intelligent"):
        runs = [case[method] for case in cases]
        achieved = [run["minutesToGoal"] for run in runs if run["minutesToGoal"] is not None]
        summary[method] = {
            **{key: sum(run[key] for run in runs) / len(runs)
               for key in ("predictionError", "temperatureError", "energy")},
            "minutesToGoal": sum(achieved) / len(achieved) if achieved else None,
            "reachedCount": len(achieved),
            "successRate": sum(run["success"] for run in runs) * 100 / len(runs),
        }
    return {"cases": cases, "summary": summary}
