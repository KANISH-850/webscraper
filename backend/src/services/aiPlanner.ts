import Groq from 'groq-sdk';

export interface ExtractionField {
    name: string;
    description: string;
    selector: string;
    type: string;
}

export interface ExtractionPlan {
    record_type: string;
    container_selector: string;
    fields: ExtractionField[];
}

export async function generateExtractionPlan(html: string, instruction: string): Promise<ExtractionPlan> {
    const AI_API_KEY = process.env.AI_API_KEY;
    if (!AI_API_KEY) {
        throw new Error("MISSING_PROVIDER_CREDENTIALS: Live scraping is unavailable because no valid scraping provider credentials are configured.");
    }

    const groq = new Groq({ apiKey: AI_API_KEY });

    const prompt = `
You are an expert Web Scraping AI. Your job is to analyze the provided HTML snippet and generate a reliable CSS selector extraction plan.

USER EXTRACTION INSTRUCTION:
${instruction || "Automatically identify the primary structured content of this page."}

HTML SNIPPET (pruned for size):
${html}

Return ONLY valid JSON that matches this schema:
{
  "record_type": "string (e.g. article, product, quote)",
  "container_selector": "string (a CSS selector that isolates each individual record container, e.g. '.quote' or '.athing')",
  "fields": [
    {
      "name": "string (the field name, e.g. 'title')",
      "description": "string (brief description)",
      "selector": "string (CSS selector *relative to the container_selector*, e.g. '.text' or 'h2 > a')",
      "type": "string"
    }
  ]
}

Ensure the CSS selectors are as generic and robust as possible. 
IMPORTANT: DO NOT WRAP YOUR RESPONSE IN MARKDOWN BLOCKQUOTES. JUST RAW JSON.
`;

    console.log("[aiPlanner] Requesting extraction plan from Groq...");
    try {
        const result = await groq.chat.completions.create({
            messages: [{ role: 'user', content: prompt }],
            model: process.env.AI_MODEL || 'openai/gpt-oss-20b',
            temperature: 0.1,
            response_format: { type: 'json_object' }
        });
        
        let text = result.choices[0]?.message?.content || "{}";
        
        // Strip markdown code blocks if Groq adds them despite instructions
        text = text.replace(/```json/gi, '').replace(/```/gi, '').trim();
        
        const plan = JSON.parse(text) as ExtractionPlan;
        
        if (!plan.container_selector || !Array.isArray(plan.fields)) {
            throw new Error("Invalid plan schema returned by AI.");
        }
        
        console.log(`[aiPlanner] Plan generated for ${plan.record_type} with ${plan.fields.length} fields.`);
        return plan;
    } catch (e: any) {
        if (e.message.includes('MISSING_PROVIDER_CREDENTIALS')) throw e;
        throw new Error(`EXTRACTION_PLAN_FAILED: Failed to generate extraction plan. ${e.message}`);
    }
}
