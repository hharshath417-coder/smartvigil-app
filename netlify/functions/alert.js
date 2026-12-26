// File location: netlify/functions/alert.js

const escapeXml = (str) =>
  String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  // Security: verify secret key in URL (?key=...)
  const expectedSecret = process.env.WEBHOOK_SECRET;
  const givenSecret = event.queryStringParameters?.key;
  if (expectedSecret && givenSecret !== expectedSecret) {
    return { statusCode: 401, body: "Unauthorized" };
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_FROM_NUMBER; // e.g.: +17372508034
  const toListRaw = process.env.ALERT_TO_NUMBERS;    // e.g.: +918270207477

  if (!accountSid || !authToken || !fromNumber || !toListRaw) {
    return { statusCode: 500, body: "Missing Twilio environment variables" };
  }

  let data;
  try {
    data = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, body: "Invalid JSON" };
  }

  const recipients = toListRaw
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);

  const facility = data.facility || "Fireworks Unit";
  const stage = data.event || "SMARTVIGIL_ALERT";
  const tempText = data.temp_c !== null && data.temp_c !== undefined ? `${data.temp_c} C` : "Sensor Fault";
  const smokeText = `${data.smoke_ppm ?? 0} PPM`;
  const flameText = data.flame ? "DETECTED" : "NO";

  const smsBody =
    `SMARTVIGIL ALERT (${stage})\n` +
    `Unit: ${facility} (${data.node_id || "DEV_01"})\n` +
    `Temp: ${tempText} | Smoke: ${smokeText} | Flame: ${flameText}\n` +
    `Map: ${data.maps_url || ""}\n` +
    `App: ${data.live_app_url || "https://smartvigil.netlify.app"}`;

  const voiceTwiml =
    `<Response><Say voice="alice">` +
    `Emergency alert from Smart Vigil. Hazard detected at ${escapeXml(facility)}. ` +
    `Temperature is ${escapeXml(tempText)}. Smoke level is ${escapeXml(smokeText)}. ` +
    `Flame status: ${escapeXml(flameText)}. Please check your alert message immediately.` +
    `</Say></Response>`;

  const authHeader = "Basic " + Buffer.from(`${accountSid}:${authToken}`).toString("base64");

  const tasks = recipients.flatMap((toNumber) => {
    const callUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json`;
    const msgUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;

    const callPromise = fetch(callUrl, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ To: toNumber, From: fromNumber, Twiml: voiceTwiml }),
    });

    const smsPromise = fetch(msgUrl, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ To: toNumber, From: fromNumber, Body: smsBody }),
    });

    return [callPromise, smsPromise];
  });

  const results = await Promise.allSettled(tasks);
  const summary = await Promise.all(
    results.map(async (r) => {
      if (r.status === "rejected") return { ok: false, error: String(r.reason) };
      return { ok: r.value.ok, status: r.value.status };
    })
  );

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sent_to: recipients.length, summary }),
  };
};
