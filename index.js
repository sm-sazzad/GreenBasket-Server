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
let categories;
let cart;

export async function connectToMongoDB() {
  try {
    await client.connect();
    const db = client.db(process.env.DB_NAME || "greenbasket");
    productsCollection = db.collection("products");
    categories = db.collection("categories");
    cart = db.collection("cart");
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

// GET /products - Get all products with search, filter, and pagination
app.get("/products", async (req, res) => {
  try {
    const {
      search,
      category,
      storeName,
      featured,
      discount,
      managerEmail,
      page = 1,
      limit = 12,
    } = req.query;

    const query = {};

    if (search) {
      query.$or = [
        { name: { $regex: search, $options: "i" } },
        { category: { $regex: search, $options: "i" } },
        { storeName: { $regex: search, $options: "i" } },
      ];
    }

    if (category && category !== "All") {
      query.category = category;
    }

    if (storeName) {
      query.storeName = storeName;
    }

    if (featured === "true") {
      query.featured = true;
    }

    if (discount === "true") {
      query.discountPrice = { $ne: null, $gt: 0 };
    }

    if (managerEmail) {
      query.managerEmail = managerEmail;
    }

    const pageNum = Math.max(1, Number(page));
    const limitNum = Math.max(1, Number(limit));
    const skip = (pageNum - 1) * limitNum;

    const [products, total] = await Promise.all([
      productsCollection
        .find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .toArray(),
      productsCollection.countDocuments(query),
    ]);

    res.json({
      products,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum),
    });
  } catch (error) {
    console.error("GET /products error:", error);
    res.status(500).json({ error: "Failed to fetch products." });
  }
});

// GET /products/:id - Get a single product by ID
app.get("/products/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid product ID." });
    }

    const product = await productsCollection.findOne({ _id: new ObjectId(id) });

    if (!product) {
      return res.status(404).json({ error: "Product not found." });
    }

    res.json(product);
  } catch (error) {
    console.error("GET /products/:id error:", error);
    res.status(500).json({ error: "Failed to fetch product." });
  }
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

// PATCH /products/:id - Update a product by ID
app.patch("/products/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid product ID." });
    }

    const updatedData = { ...req.body };
    delete updatedData._id;

    if (updatedData.price !== undefined) {
      updatedData.price = Number(updatedData.price);
    }
    if (updatedData.discountPrice !== undefined) {
      updatedData.discountPrice =
        updatedData.discountPrice === "" || updatedData.discountPrice === null
          ? null
          : Number(updatedData.discountPrice);
    }
    if (updatedData.stock !== undefined) {
      updatedData.stock = Number(updatedData.stock);
    }
    updatedData.updatedAt = new Date();

    const result = await productsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updatedData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ error: "Product not found." });
    }

    res.json(result);
  } catch (error) {
    console.error("PATCH /products/:id error:", error);
    res.status(500).json({ error: "Failed to update product." });
  }
});

// DELETE /products/:id - Delete a product by ID
app.delete("/products/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid product ID." });
    }

    const result = await productsCollection.deleteOne({
      _id: new ObjectId(id),
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({ error: "Product not found." });
    }

    res.json(result);
  } catch (error) {
    console.error("DELETE /products/:id error:", error);
    res.status(500).json({ error: "Failed to delete product." });
  }
});

// GET /special-offers - Get discounted / special offer products
app.get("/special-offers", async (req, res) => {
  const query = {
    $or: [{ isSpecialOffer: true }, { discountPercent: { $gt: 0 } }],
  };
  const result = await productsCollection
    .find(query)
    .sort({ discountPercent: -1, createdAt: -1 })
    .toArray();
  res.send(result);
});

// GET /stores - Get unique stores using MongoDB aggregation
app.get("/stores", async (req, res) => {
  const result = await productsCollection
    .aggregate([
      {
        $group: {
          _id: "$storeName",
          totalProducts: { $sum: 1 },
          image: { $first: "$image" },
          categories: { $addToSet: "$category" },
        },
      },
      { $sort: { totalProducts: -1 } },
    ])
    .toArray();
  res.send(result);
});

// GET /categories - Get all categories
app.get("/categories", async (req, res) => {
  const result = await categories.find().toArray();
  res.send(result);
});

// Cart endpoints
app.get("/cart", async (req, res) => {
  const email = req.query.email;
  const query = email ? { userEmail: email } : {};
  const result = await cart.find(query).sort({ createdAt: -1 }).toArray();
  res.send(result);
});

app.post("/cart", async (req, res) => {
  const item = req.body;
  const qty = Number(item.quantity || 1);

  const existing = await cart.findOne({
    userEmail: item.userEmail,
    productId: item.productId,
  });

  if (existing) {
    const result = await cart.updateOne(
      { _id: existing._id },
      { $inc: { quantity: qty } }
    );
    return res.send(result);
  }

  const result = await cart.insertOne({
    ...item,
    price: Number(item.price),
    quantity: qty,
    createdAt: new Date(),
  });
  res.send(result);
});

app.patch("/cart/:id", async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid cart item ID" });
  }
  const query = { _id: new ObjectId(id) };
  const updatedDoc = {
    $set: {
      quantity: Math.max(1, Number(req.body.quantity)),
    },
  };
  const result = await cart.updateOne(query, updatedDoc);
  res.send(result);
});

app.delete("/cart/clear/:email", async (req, res) => {
  const { email } = req.params;
  const result = await cart.deleteMany({ userEmail: email });
  res.send(result);
});

app.delete("/cart/:id", async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid cart item ID" });
  }
  const query = { _id: new ObjectId(id) };
  const result = await cart.deleteOne(query);
  res.send(result);
});

connectToMongoDB().then(() => {
  app.listen(port, () => {
    console.log(`GreenBasket server is running on port ${port}`);
  });
});
