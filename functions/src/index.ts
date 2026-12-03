import { setGlobalOptions } from "firebase-functions/v2";
import { onRequest } from "firebase-functions/v2/https";
import { handleHealth } from "./health.js";

// すべての処理を東京リージョンで動かし、想定外の大量アクセスで費用が膨らまないよう上限を設ける。
setGlobalOptions({ region: "asia-northeast1", maxInstances: 5 });

export const health = onRequest((req, res) => {
  const result = handleHealth(req.method);
  if (result.headers) res.set(result.headers);
  res.status(result.status).json(result.body);
});
