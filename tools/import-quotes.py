"""Convert a directory of sorted QuantLab NPZ quote shards into a local snapshot.

Maintenance command only. Usage: python tools/import-quotes.py SOURCE [--output DIR]
Requires NumPy. The website reads the resulting files directly using Node.js.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

import numpy as np


# Quote format 1. Each record is 72 bytes, little endian. The corresponding
# offsets are in server/quotes.js. Price fields are integer cents.
PRICES = ("open", "high", "low", "close", "limit_up", "limit_down")
NUMBERS = ("amount", "volume", "factor", "dividend", "bonus")
RECORD = np.dtype([
    ("date", "<u2"), ("name", "<u2"),
    *((key, "<i4") for key in PRICES),
    ("risk", "?"), ("special", "?"), ("suspended", "?"), ("padding", "u1"),
    *((key, "<f8") for key in NUMBERS),
])


def encode(source, days, names):
    rows = np.zeros(len(source["date"]), dtype=RECORD)
    for key, values in (("date", days), ("name", names)):
        indices = source[key]
        if not len(indices) or np.min(indices) < 0 or np.max(indices) >= len(values):
            raise ValueError(f"无效的 {key} 索引")
        rows[key] = indices
    for key in PRICES:
        cents = source[key] * 100
        valid = np.isfinite(cents)
        if np.any(valid & ((cents < 0) | (cents >= 2**31) | (abs(cents - np.rint(cents)) > 1e-6))):
            raise ValueError(f"无法精确存储 {key} 价格")
        rows[key] = np.where(valid, np.rint(cents), -1)
    for key in (*NUMBERS, "risk", "special", "suspended"):
        rows[key] = source[key]
    return rows


def by_stock(files, days, codes, names):
    # A security may straddle two input files. Store all its bars contiguously.
    pending = None
    for path in files:
        with np.load(path, allow_pickle=False) as source:
            for key, values in (("_date", days), ("_code", codes), ("_name", names)):
                if not np.array_equal(source[key], values):
                    raise ValueError(f"{path.name} 的 {key} 字典与首个分片不一致")
            ids = source["code"]
            rows = encode(source, days, names)
        if len(ids) != len(rows) or np.min(ids) < 0 or np.max(ids) >= len(codes):
            raise ValueError(f"{path.name} 证券索引无效")
        bounds = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1, len(ids)]
        for start, end in zip(bounds[:-1], bounds[1:]):
            code = codes[ids[start]]
            group = rows[start:end]
            if pending is not None:
                prev_code, prev_group = pending
                if prev_code == code:
                    group = np.concatenate((prev_group, group))
                else:
                    yield prev_code, prev_group
            pending = code, group
    if pending is not None:
        yield pending


def convert(folder, output):
    files = sorted(folder.glob("*.npz"))
    if not files:
        raise ValueError("没有找到行情分片")
    if all(p.stem.isdigit() for p in files) and any(int(p.stem) != i for i, p in enumerate(files)):
        raise ValueError("行情分片编号不连续")
    with np.load(files[0], allow_pickle=False) as first:
        days, codes, names = (first[k].tolist() for k in ("_date", "_code", "_name"))
    if not days or days != sorted(set(days)) or len(days) > 65536 or len(names) > 65536:
        raise ValueError("交易日或名称字典无效")
    if not all(re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) for d in days):
        raise ValueError("交易日格式无效")
    if not all(re.fullmatch(r"[036]\d{5}", code) for code in codes):
        raise ValueError("当前导入器只支持沪深股票")

    manifest = {"format": 1, "days": days, "names": names, "files": [], "stocks": []}
    stock_codes = set()
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as temp:
        # Write immutable files capped at one million rows per file. The index
        # is replaced only after the entire snapshot has passed validation.
        def flush(data):
            digest = hashlib.sha256(data).hexdigest()
            target = output / (digest + ".bin")
            tmp = Path(temp) / target.name
            tmp.write_bytes(data)
            os.replace(tmp, target)
            manifest["files"].append([digest, len(data)])
            data.clear()

        block = bytearray()
        for code, rows in by_stock(files, days, codes, names):
            dates = rows["date"]
            if code in stock_codes or np.any(dates[1:] <= dates[:-1]):
                raise ValueError(f"{code} 的行情重复或顺序错误")
            stock_codes.add(code)
            if len(block) + rows.nbytes > 1_000_000 * RECORD.itemsize:
                flush(block)
            manifest["stocks"].append([
                code, int(rows["name"][-1]), int(dates[0]), int(dates[-1]),
                len(manifest["files"]), len(block), len(rows),
            ])
            block.extend(rows.tobytes())
        if len(stock_codes) != len(codes):
            raise ValueError("行情分片不完整")
        flush(block)
        index = Path(temp) / "index.json"
        index.write_bytes(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode())
        os.replace(index, output / index.name)
    count = sum(row[-1] for row in manifest["stocks"])
    print(f"{days[0]} ~ {days[-1]} | {len(days)} days | {len(stock_codes)} stocks | {count} bars")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "local" / "quotes")
    args = parser.parse_args()
    convert(args.source, args.output)
