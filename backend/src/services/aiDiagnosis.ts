import Groq from 'groq-sdk';
import { ExtractionPlan } from './aiPlanner';

export async function analyzeSchemaDrift(
  html: string,
  oldPlan: ExtractionPlan,
  validationErrors: string,
  instruction: string
): Promise<{ diagnosis: string; newPlan: ExtractionPlan; confidence: number }> {
  
  const AI_API_KEY = process.env.AI_API_KEY;
  if (!AI_API_KEY) throw new Error("MISSING_PROVIDER_CREDENTIALS");

  const groq = new Groq({ apiKey: AI_API_KEY });

  const prompt = `
You are an expert Web Scraping AI. A website's structure has changed, and the previous CSS extraction plan failed.

PREVIOUS PLAN:
${JSON.stringify(oldPlan, null, 2)}

VALIDATION ERRORS:
${validationErrors}

USER EXTRACTION INSTRUCTION:
${instruction || "Automatically identify the primary structured content."}

NEW HTML SNIPPET (pruned):
${html}

Your task is to analyze the HTML and generate a REPAIRED Extraction Plan.
You MUST output ONLY valid JSON in this exact format:
{
  "diagnosis": "string (Briefly explain what changed in the HTML)",
  "confidence": 0.95,
  "newPlan": {
    "record_type": "string",
    "container_selector": "string",
    "fields": [
      {
        "name": "string (Must match the expected schema names)",
        "description": "string",
        "selector": "string",
        "type": "string"
      }
    ]
  }
}

DO NOT USE MARKDOWN BLOCKQUOTES. JUST RAW JSON.
`;

  console.log("[aiDiagnosis] Requesting repair strategy from Groq...");
  
  const result = await groq.chat.completions.create({
      messages: [{ role: 'user', content: prompt }],
      model: process.env.AI_MODEL || 'openai/gpt-oss-20b',
      temperature: 0.1,
      response_format: { type: 'json_object' }
  });
  
  let text = result.choices[0]?.message?.content || "{}";
  text = text.replace(/```json/gi, '').replace(/```/gi, '').trim();
  
  try {
      const parsed = JSON.parse(text);
      if (!parsed.newPlan || !parsed.newPlan.container_selector) {
          throw new Error("Invalid structure returned.");
      }
      return parsed;
  } catch (e: any) {
      throw new Error(`AI generated invalid JSON: ${e.message}`);
  }
}
