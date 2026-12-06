# スタックちゃんのカメラの写真から、人の顔の位置を探す（server.mjs が起動したままにして使う）。
# 1行に1つ JPEG のパスを受け取り、1行の JSON で返す: {"w":幅,"h":高さ,"bright":明るさ0〜255,"faces":[[中心x,中心y,大きさ],…]}（大きい順）
# 顔さがしは OpenCV の YuNet（cv2.FaceDetectorYN）。モデル models/face_detection_yunet_2023mar.onnx（opencv_zoo、約 230KB）が要る。
# モデルがなければ {"error":"nomodel"} を返し、server.mjs は顔の方を向く動きを止める。
# 写真は小さい（320x240）ので 2 倍にしてから探す。暗いときは明るさを持ち上げる
import json
import os
import sys

os.environ.setdefault('OPENCV_LOG_LEVEL', 'ERROR')  # 起動のたびの警告を出さない
import cv2  # noqa: E402

MODEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models', 'face_detection_yunet_2023mar.onnx')
det = cv2.FaceDetectorYN.create(MODEL, '', (320, 320), 0.6, 0.3, 50) if os.path.exists(MODEL) else None


def find(path):
    img = cv2.imread(path)
    if img is None:
        return {'error': 'read'}
    h, w = img.shape[:2]
    bright = round(float(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).mean()), 1)
    if det is None:
        return {'error': 'nomodel', 'w': w, 'h': h, 'bright': bright}
    src = img
    if bright < 80:
        src = cv2.convertScaleAbs(img, alpha=min(4.0, 110 / max(bright, 1)), beta=0)
    scale = 2 if max(w, h) <= 400 else 1
    if scale != 1:
        src = cv2.resize(src, (w * scale, h * scale), interpolation=cv2.INTER_LINEAR)
    det.setInputSize((src.shape[1], src.shape[0]))
    _, found = det.detect(src)
    faces = []
    for f in (found if found is not None else []):
        x, y, fw, fh = (float(v) / scale for v in f[:4])
        faces.append((x + fw / 2, y + fh / 2, max(fw, fh)))
    faces.sort(key=lambda f: -f[2])
    return {'w': w, 'h': h, 'bright': bright, 'faces': [[round(a, 1) for a in f] for f in faces]}


for line in sys.stdin:
    path = line.strip()
    if not path:
        continue
    try:
        out = find(path)
    except Exception as e:  # noqa: BLE001
        out = {'error': str(e)}
    sys.stdout.write(json.dumps(out) + '\n')
    sys.stdout.flush()
