
import OpenAI from "openai";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const client = new OpenAI({
  baseURL: "https://integrate.api.nvidia.com/v1",
  apiKey: process.env.NVIDIA_API_KEY,
});

export async function POST(request: Request) {
  try {
    if (!process.env.NVIDIA_API_KEY) {
      return NextResponse.json(
        { error: "NVIDIA API key is not configured." },
        { status: 500 }
      );
    }

    const body = await request.json();
    const question = body.question;

    if (
      typeof question !== "string" ||
      question.trim().length === 0 ||
      question.length > 4000
    ) {
      return NextResponse.json(
        { error: "Enter a valid question." },
        { status: 400 }
      );
    }

    const completion = await client.chat.completions.create({
      model: "nvidia/nemotron-3-ultra-550b-a55b",
      messages: [
        {
          role: "system",
          content: "You are MARKTICKR AI, a professional financial research assistant. Explain financial topics clearly. Never invent live prices or financial data. Explain risks and distinguish facts from estimates."
        },
        {
          role: "user",
          content: question.trim()
        }
      ],
      temperature: 1,
      max_tokens: 1200
    });

    const answer = completion.choices[0]?.message?.content;

    return NextResponse.json({
      answer: answer || "The AI did not return a response."
    });

  } catch (error) {
    console.error("MARKTICKR AI error:", error);

    return NextResponse.json(
      { error: "AI request failed. Check your NVIDIA API access and try again." },
      { status: 500 }
    );
  }
}
