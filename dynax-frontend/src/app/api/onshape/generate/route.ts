import { NextRequest, NextResponse } from "next/server";

const ALLOWED_ORIGIN = "https://ai.dynax.app";
const ONSHAPE_BASE_URL = "https://cad.onshape.com/api/v6";
const ONSHAPE_TIMEOUT_MS = 30_000;
const TRANSLATION_POLL_INTERVAL_MS = 2_000;
const TRANSLATION_POLL_MAX_ATTEMPTS = 30;

function corsHeaders(): HeadersInit {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

interface OnshapeGenerateRequestBody {
  deviceType: string;
  documentId: string;
  workspaceId: string;
  elementId: string;
  parameters: Record<string, number | string>;
}

interface OnshapeTranslationStatus {
  requestState: "ACTIVE" | "DONE" | "FAILED";
  resultExternalDataIds?: string[];
  failureReason?: string;
}

function isValidRequestBody(body: unknown): body is OnshapeGenerateRequestBody {
  if (!body || typeof body !== "object") return false;
  const b = body as Record<string, unknown>;
  if (typeof b.deviceType !== "string" || !b.deviceType) return false;
  if (typeof b.documentId !== "string" || !b.documentId) return false;
  if (typeof b.workspaceId !== "string" || !b.workspaceId) return false;
  if (typeof b.elementId !== "string" || !b.elementId) return false;
  if (!b.parameters || typeof b.parameters !== "object" || Array.isArray(b.parameters)) return false;
  for (const value of Object.values(b.parameters as Record<string, unknown>)) {
    if (typeof value !== "number" && typeof value !== "string") return false;
  }
  return true;
}

function getOnshapeAuthHeader(): string {
  const accessKey = process.env.ONSHAPE_ACCESS_KEY;
  const secretKey = process.env.ONSHAPE_SECRET_KEY;
  if (!accessKey || !secretKey) {
    throw new Error("OnShape credentials are not configured");
  }
  const encoded = Buffer.from(`${accessKey}:${secretKey}`).toString("base64");
  return `Basic ${encoded}`;
}

function withTimeout(ms: number): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timeoutId),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// OnShape's translations API ignores the requested unit for STL coordinate
// values, which are always emitted in meters — rescale to millimeters.
function scaleBinaryStlToMillimeters(buffer: ArrayBuffer): ArrayBuffer {
  const result = buffer.slice(0);
  const view = new DataView(result);
  const triangleCount = view.getUint32(80, true);
  let offset = 84;
  for (let i = 0; i < triangleCount; i++) {
    offset += 12; // skip normal vector
    for (let j = 0; j < 9; j++) {
      const val = view.getFloat32(offset, true);
      view.setFloat32(offset, val * 1000, true);
      offset += 4;
    }
    offset += 2; // skip attribute byte count
  }
  return result;
}

function scaleAsciiStlToMillimeters(buffer: ArrayBuffer): ArrayBuffer {
  const text = new TextDecoder().decode(buffer);

  const scaled = text.replace(
    /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g,
    (_match, x, y, z) => {
      const sx = (parseFloat(x) * 1000).toFixed(6);
      const sy = (parseFloat(y) * 1000).toFixed(6);
      const sz = (parseFloat(z) * 1000).toFixed(6);
      return `vertex ${sx} ${sy} ${sz}`;
    }
  );

  return new TextEncoder().encode(scaled).buffer;
}

function needsScaling(buffer: ArrayBuffer): boolean {
  // Check if STL needs meter to mm conversion by sampling the first vertex coordinate.
  const text = new TextDecoder().decode(buffer.slice(0, 500));

  if (text.startsWith("solid")) {
    // ASCII STL - check first vertex value
    const match = text.match(/vertex\s+([\d.eE+-]+)/);
    if (match) {
      const val = Math.abs(parseFloat(match[1]));
      return val < 1.0 && val > 0; // meter scale
    }
  } else {
    // Binary STL - check first vertex
    const view = new DataView(buffer);
    const firstVertex = Math.abs(view.getFloat32(84 + 12, true));
    return firstVertex < 1.0 && firstVertex > 0;
  }
  return false;
}

function scaleStlToMillimeters(buffer: ArrayBuffer): ArrayBuffer {
  // ASCII STL starts with "solid"
  const header = new Uint8Array(buffer, 0, 5);
  const isAscii =
    header[0] === 115 && // s
    header[1] === 111 && // o
    header[2] === 108 && // l
    header[3] === 105 && // i
    header[4] === 100; // d

  if (isAscii) {
    console.log("STL is ASCII — scaling text");
    return scaleAsciiStlToMillimeters(buffer);
  } else {
    console.log("STL is binary — scaling bytes");
    return scaleBinaryStlToMillimeters(buffer);
  }
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, {
    status: 200,
    headers: corsHeaders(),
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  console.log('[onshape] POST received');

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400, headers: corsHeaders() }
    );
  }

  if (!isValidRequestBody(body)) {
    return NextResponse.json(
      { error: "Invalid parameters: deviceType, documentId, workspaceId, elementId, and parameters are required" },
      { status: 400, headers: corsHeaders() }
    );
  }

  const { documentId, workspaceId, elementId, parameters } = body;

  let authHeader: string;
  try {
    authHeader = getOnshapeAuthHeader();
  } catch {
    return NextResponse.json(
      { error: "OnShape authentication is not configured on the server" },
      { status: 401, headers: corsHeaders() }
    );
  }

  const configUrl = `${ONSHAPE_BASE_URL}/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/configuration`;
  const translationsUrl = `${ONSHAPE_BASE_URL}/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/translations`;

  try {
    const configTimeout = withTimeout(ONSHAPE_TIMEOUT_MS);
    let configResponse: Response;
    try {
      configResponse = await fetch(configUrl, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(parameters),
        signal: configTimeout.signal,
      });
    } finally {
      configTimeout.cancel();
    }

    if (configResponse.status === 401 || configResponse.status === 403) {
      return NextResponse.json(
        { error: "OnShape authentication failed" },
        { status: 401, headers: corsHeaders() }
      );
    }

    if (configResponse.status === 429) {
      const retryAfter = configResponse.headers.get("retry-after") ?? "60";
      return NextResponse.json(
        { error: "OnShape rate limit exceeded", retryAfter },
        { status: 429, headers: { ...corsHeaders(), "Retry-After": retryAfter } }
      );
    }

    if (!configResponse.ok) {
      return NextResponse.json(
        { error: `OnShape configuration request failed: ${configResponse.status}` },
        { status: 500, headers: corsHeaders() }
      );
    }

    // TEMPORARY DEBUG: log why the parts lookup is failing.
    try {
      const partsResponse = await fetch(
        `${ONSHAPE_BASE_URL}/parts/d/${documentId}/w/${workspaceId}`,
        { headers: { Authorization: authHeader, Accept: "application/json" } }
      );
      const partsData: unknown = await partsResponse.json();
      if (!partsResponse.ok) {
        const err = partsData as { message?: string; status?: number; code?: string };
        console.log("Parts error:", err.message, "status:", err.status);
        console.log("Parts API error:", JSON.stringify(partsData));
      } else {
        console.log("Parts:", JSON.stringify(partsData));
      }
    } catch (partsError) {
      console.log("Parts lookup failed:", partsError);
    }

    // STEP 1 — start the STL translation job.
    const translationBody = {
      formatName: "STL",
      storeInDocument: false,
      configuration: "default",
      grouping: true,
      scale: 1.0,
      unit: "MILLIMETER",
      angleTolerance: 0.1,
      chordTolerance: 0.1,
      mode: "binary",
      resolution: "fine",
      partIds: "",
    };

    const startTimeout = withTimeout(ONSHAPE_TIMEOUT_MS);
    let startResponse: Response;
    try {
      startResponse = await fetch(translationsUrl, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(translationBody),
        signal: startTimeout.signal,
      });
    } finally {
      startTimeout.cancel();
    }

    if (startResponse.status === 401 || startResponse.status === 403) {
      return NextResponse.json(
        { error: "OnShape authentication failed" },
        { status: 401, headers: corsHeaders() }
      );
    }

    if (startResponse.status === 429) {
      const retryAfter = startResponse.headers.get("retry-after") ?? "60";
      return NextResponse.json(
        { error: "OnShape rate limit exceeded", retryAfter },
        { status: 429, headers: { ...corsHeaders(), "Retry-After": retryAfter } }
      );
    }

    if (!startResponse.ok) {
      return NextResponse.json(
        { error: `OnShape translation request failed: ${startResponse.status}` },
        { status: 500, headers: corsHeaders() }
      );
    }

    const startBody = (await startResponse.json()) as { id?: string };
    const translationId = startBody.id;
    if (!translationId) {
      return NextResponse.json(
        { error: "OnShape translation response did not include an id" },
        { status: 500, headers: corsHeaders() }
      );
    }

    // STEP 2 — poll for completion.
    const translationStatusUrl = `${ONSHAPE_BASE_URL}/translations/${translationId}`;
    let resultExternalDataIds: string[] | undefined;

    for (let attempt = 0; attempt < TRANSLATION_POLL_MAX_ATTEMPTS; attempt++) {
      const pollTimeout = withTimeout(ONSHAPE_TIMEOUT_MS);
      let pollResponse: Response;
      try {
        pollResponse = await fetch(translationStatusUrl, {
          method: "GET",
          headers: {
            Authorization: authHeader,
            Accept: "application/json",
          },
          signal: pollTimeout.signal,
        });
      } finally {
        pollTimeout.cancel();
      }

      if (pollResponse.status === 401 || pollResponse.status === 403) {
        return NextResponse.json(
          { error: "OnShape authentication failed" },
          { status: 401, headers: corsHeaders() }
        );
      }

      if (!pollResponse.ok) {
        return NextResponse.json(
          { error: `OnShape translation status request failed: ${pollResponse.status}` },
          { status: 500, headers: corsHeaders() }
        );
      }

      const status = (await pollResponse.json()) as OnshapeTranslationStatus;

      if (status.requestState === "DONE") {
        resultExternalDataIds = status.resultExternalDataIds;
        break;
      }

      if (status.requestState === "FAILED") {
        return NextResponse.json(
          { error: `OnShape translation failed: ${status.failureReason ?? "unknown reason"}` },
          { status: 500, headers: corsHeaders() }
        );
      }

      await sleep(TRANSLATION_POLL_INTERVAL_MS);
    }

    if (!resultExternalDataIds || resultExternalDataIds.length === 0) {
      return NextResponse.json(
        { error: "OnShape translation timed out" },
        { status: 504, headers: corsHeaders() }
      );
    }

    // STEP 3 — download the translated STL.
    const downloadUrl = `${ONSHAPE_BASE_URL}/documents/d/${documentId}/externaldata/${resultExternalDataIds[0]}`;
    const downloadTimeout = withTimeout(ONSHAPE_TIMEOUT_MS);
    let downloadResponse: Response;
    try {
      downloadResponse = await fetch(downloadUrl, {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/octet-stream",
        },
        signal: downloadTimeout.signal,
      });
    } finally {
      downloadTimeout.cancel();
    }

    if (downloadResponse.status === 401 || downloadResponse.status === 403) {
      return NextResponse.json(
        { error: "OnShape authentication failed" },
        { status: 401, headers: corsHeaders() }
      );
    }

    if (!downloadResponse.ok) {
      return NextResponse.json(
        { error: `OnShape STL download failed: ${downloadResponse.status}` },
        { status: 500, headers: corsHeaders() }
      );
    }

    const stlBuffer = await downloadResponse.arrayBuffer();
    const scaledBuffer = needsScaling(stlBuffer)
      ? scaleStlToMillimeters(stlBuffer)
      : stlBuffer;

    return new NextResponse(scaledBuffer, {
      status: 200,
      headers: {
        ...corsHeaders(),
        "Content-Type": "application/octet-stream",
      },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return NextResponse.json(
        { error: "OnShape request timed out" },
        { status: 504, headers: corsHeaders() }
      );
    }

    return NextResponse.json(
      { error: "An unexpected error occurred while generating the device" },
      { status: 500, headers: corsHeaders() }
    );
  }
}
