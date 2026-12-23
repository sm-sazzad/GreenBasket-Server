import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

const app = express();
const port = process.env.PORT || 5000;

// middleware
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  })
);
app.use(express.json());

const uri = process.env.MONGODB_URI;
const client = new MongoClient(uri);

let productsCollection;

export async function connectToMongoDB() {
  try {
    await client.connect();
    const db = client.db(process.env.DB_NAME || "greenbasket");
    productsCollection = db.collection("products");
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
    throw err;
  }
}

app.get("/", (req, res) => {
  res.send("GreenBasket server is running");
});

// POST /products - Add a new grocery product
app.post("/products", async (req, res) => {
  try {
    const product = {
      ...req.body,
      price: Number(req.body.price),
      discountPrice:
        req.body.discountPrice !== undefined && req.body.discountPrice !== ""
          ? Number(req.body.discountPrice)
          : null,
      stock: Number(req.body.stock ?? 0),
      createdAt: new Date(),
    };

    const result = await productsCollection.insertOne(product);
    res.status(201).json(result);
  } catch (error) {
    console.error("POST /products error:", error);
    res.status(500).json({ error: "Failed to add product." });
  }
});

connectToMongoDB().then(() => {
  app.listen(port, () => {
    console.log(`GreenBasket server is running on port ${port}`);
  });
});
