import { GoogleGenAI, Type } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL = "gemini-3.5-flash-lite";

// 1. Gemini-র জন্য ২টি টুল (Function)
const tools = [
  {
    functionDeclarations: [
      {
        name: "searchProducts",
        description:
          "Search GreenBasket MongoDB products by keyword, category, discount status, or sort order.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            search: {
              type: Type.STRING,
              description: "English keyword (e.g. 'tomato', 'beef', 'rice', 'oil').",
            },
            category: {
              type: Type.STRING,
              description: "Category name (e.g. 'Vegetables', 'Fruits', 'Dairy', 'Meat').",
            },
            onlyDiscounted: {
              type: Type.BOOLEAN,
              description: "True to return only discounted products.",
            },
            sortBy: {
              type: Type.STRING,
              description: "price_asc | price_desc | discount_desc | sold_desc | stock_desc",
            },
          },
        },
      },
      {
        name: "getStoreHighlights",
        description:
          "Get highest discount, cheapest, priciest, best selling, and highest stock products.",
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      },
    ],
  },
];

// 2. প্রোডাক্ট থেকে শুধু দরকারি তথ্য নেওয়া (ফ্রন্টএন্ড কার্ডের জন্য)
function cleanProduct(p) {
  return {
    _id: String(p._id),
    name: p.name,
    category: p.category,
    image: p.image,
    price: p.price,
    discountPrice: p.discountPrice ?? null,
    discountPercent: p.discountPercent ?? 0,
    unit: p.unit,
    storeName: p.storeName,
    stock: p.stock,
    soldCount: p.soldCount ?? 0,
  };
}

// 3. MongoDB থেকে প্রোডাক্ট সার্চ করা
async function searchProducts(productsCollection, args = {}) {
  const query = {};

  if (args.search) {
    const regex = new RegExp(args.search, "i");
    query.$or = [{ name: regex }, { category: regex }, { tags: regex }];
  }

  if (args.category) {
    query.category = { $regex: args.category, $options: "i" };
  }

  if (args.onlyDiscounted) {
    query.$or = [
      { discountPercent: { $gt: 0 } },
      { discountPrice: { $ne: null, $gt: 0 } },
      { isSpecialOffer: true },
    ];
  }

  const sortMap = {
    price_asc: { price: 1 },
    price_desc: { price: -1 },
    discount_desc: { discountPercent: -1 },
    sold_desc: { soldCount: -1 },
    stock_desc: { stock: -1 },
  };
  const sortOption = sortMap[args.sortBy] || { createdAt: -1 };

  return productsCollection.find(query).sort(sortOption).limit(8).toArray();
}

// 4. MongoDB থেকে স্টোর হাইলাইটস আনা
async function getStoreHighlights(productsCollection) {
  const [topDiscount, cheapest, priciest, bestSelling, highestStock] =
    await Promise.all([
      productsCollection
        .find({
          $or: [
            { discountPercent: { $gt: 0 } },
            { discountPrice: { $ne: null, $gt: 0 } },
          ],
        })
        .sort({ discountPercent: -1 })
        .limit(3)
        .toArray(),
      productsCollection.find().sort({ price: 1 }).limit(2).toArray(),
      productsCollection.find().sort({ price: -1 }).limit(2).toArray(),
      productsCollection.find().sort({ soldCount: -1 }).limit(3).toArray(),
      productsCollection.find().sort({ stock: -1 }).limit(3).toArray(),
    ]);

  return { topDiscount, cheapest, priciest, bestSelling, highestStock };
}

// 5. মূল ফাংশন (index.js থেকে কল করা হয়)
export async function askGroceryAI(message, productsCollection) {
  const systemInstruction = `You are GreenBasket AI, a helpful grocery shopping assistant.
Reply in the same language the user uses (Bengali, Banglish, or English).
Never use markdown asterisks like **bold** or *italic*. Use clean plain text with simple dashes (-).
Always use the tools to check live MongoDB data for products, prices, discounts, stock, best sellers, or cooking ingredients.`;

  // ধাপ ১: ইউজারের প্রশ্ন ও টুলগুলো Gemini-কে দেওয়া
  let response = await ai.models.generateContent({
    model: MODEL,
    contents: message,
    config: { systemInstruction, tools },
  });

  // tool call বের করা
  const parts = response.candidates?.[0]?.content?.parts || [];
  const calls =
    response.functionCalls?.length > 0
      ? response.functionCalls
      : parts.filter((p) => p.functionCall).map((p) => p.functionCall);

  const productMap = new Map();
  const saveProducts = (list = []) => {
    for (const p of list) {
      if (p && p._id) productMap.set(String(p._id), cleanProduct(p));
    }
  };

  // ধাপ ২: Gemini যদি টুল কল করে, MongoDB থেকে আসল ডাটা আনা
  if (calls.length > 0) {
    for (const call of calls) {
      if (call.name === "searchProducts") {
        let list = await searchProducts(productsCollection, call.args);
        if (list.length === 0) {
          list = await searchProducts(productsCollection, {
            sortBy: "stock_desc",
          });
        }
        saveProducts(list);
      } else if (call.name === "getStoreHighlights") {
        const highlights = await getStoreHighlights(productsCollection);
        saveProducts(highlights.topDiscount);
        saveProducts(highlights.bestSelling);
        saveProducts(highlights.cheapest);
      }
    }

    const foundList = Array.from(productMap.values());
    const dataText = foundList
      .map(
        (p) =>
          `- ${p.name} (${p.category}) | Store: ${p.storeName} | Price: ৳${p.discountPrice ?? p.price}${p.discountPercent ? ` (${p.discountPercent}% off)` : ""}/${p.unit} | Stock: ${p.stock}`
      )
      .join("\n");

    // ধাপ ৩: আসল ডাটা দিয়ে ফাইনাল উত্তর তৈরি করা
    response = await ai.models.generateContent({
      model: MODEL,
      contents: `User asked: "${message}"\n\nLive MongoDB products:\n${dataText || "No matching products found."}`,
      config: { systemInstruction },
    });
  }

  // উত্তর রিটার্ন করা
  const products = Array.from(productMap.values()).slice(0, 6);
  const reply =
    response.text ||
    (products.length > 0
      ? "Here are the matching products:\n" +
        products.map((p) => `- ${p.name}: ৳${p.discountPrice ?? p.price}/${p.unit}`).join("\n")
      : "Sorry, I couldn't generate a response right now.");

  return { reply, products };
}
