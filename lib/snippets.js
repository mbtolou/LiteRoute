export function generateSnippets({ baseUrl, virtualKeyToken, model = 'auto' }) {
  const cleanUrl = String(baseUrl || 'http://localhost:8787').replace(/\/+$/, '');
  const apiBase = `${cleanUrl}/v1`;
  const token = virtualKeyToken || 'sk-lr-YOUR_VIRTUAL_KEY';
  const targetModel = model || 'auto';

  const python = `from openai import OpenAI

client = OpenAI(
    base_url="${apiBase}",
    api_key="${token}",
)

response = client.chat.completions.create(
    model="${targetModel}",
    messages=[
        {"role": "user", "content": "سلام! وضعیت سرویس چطور است؟"}
    ],
)

print(response.choices[0].message.content)`;

  const javascript = `const response = await fetch("${apiBase}/chat/completions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Authorization": "Bearer ${token}"
  },
  body: JSON.stringify({
    model: "${targetModel}",
    messages: [
      { role: "user", content: "سلام! یک جمله کوتاه بنویس." }
    ]
  })
});

const data = await response.json();
console.log(data.choices[0].message.content);`;

  const curl = `curl -X POST "${apiBase}/chat/completions" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${token}" \\
  -d '{
    "model": "${targetModel}",
    "messages": [
      {"role": "user", "content": "سلام!"}
    ]
  }'`;

  const curlStream = `curl -N -X POST "${apiBase}/chat/completions" \\
  -H "Content-Type": "application/json" \\
  -H "Authorization: Bearer ${token}" \\
  -d '{
    "model": "${targetModel}",
    "stream": true,
    "messages": [
      {"role": "user", "content": "شعر کوتاهی بگو"}
    ]
  }'`;

  return { python, javascript, curl, curlStream, apiBase };
}
