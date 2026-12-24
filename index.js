import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import Stripe from "stripe";
import verifyToken from "./verifyToken.js";
import { askGroceryAI } from "./aiAssistant.js";

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;

const app = express();
const port = process.env.PORT || 5000;

// middleware
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  }),
);

// Helper: verify & save a paid Stripe session into MongoDB orders
async function saveStripePaidOrder(session) {
  if (!session || session.payment_status !== "paid") return null;

  const existing = await orders.findOne({ transactionId: session.id });
  if (existing) return existing;

  const userEmail =
    session.metadata?.userEmail || session.customer_details?.email || "";
  if (!userEmail) return null;

  const cartItems = await cart.find({ userEmail }).toArray();
  if (cartItems.length === 0) return null;

  const subtotal = cartItems.reduce(
    (sum, item) => sum + Number(item.price) * Number(item.quantity),
    0,
  );
  const deliveryCharge = subtotal >= 1000 ? 0 : 60;
  const code = (session.metadata?.couponCode || "").trim().toUpperCase();
  const couponDiscount =
    code === "FRESH10"
      ? Math.round(subtotal * 0.1)
      : code === "SAVE50"
        ? Math.min(50, subtotal)
        : 0;
  const amountPaid = session.amount_total
    ? session.amount_total / 100
    : Math.max(0, subtotal + deliveryCharge - couponDiscount);

  const newOrder = {
    orderNumber: `GB-${Date.now()}`,
    customerEmail: userEmail,
    customerName:
      session.metadata?.customerName ||
      session.customer_details?.name ||
      "Customer",
    contactNumber: session.metadata?.contactNumber || "",
    deliveryAddress: session.metadata?.deliveryAddress || "",
    items: cartItems,
    subtotal,
    couponCode: couponDiscount > 0 ? code : null,
    couponDiscount,
    deliveryCharge,
    totalAmount: amountPaid,
    paymentMethod: "Stripe",
    paymentStatus: "Paid",
    transactionId: session.id,
    paidAt: new Date(),
    orderStatus: "pending",
    createdAt: new Date(),
  };

  try {
    await orders.insertOne(newOrder);
  } catch (err) {
    // Handle concurrent webhook + /success race (duplicate transactionId)
    if (err?.code === 11000) {
      return orders.findOne({ transactionId: session.id });
    }
    throw err;
  }

  for (const item of cartItems) {
    if (item.productId && ObjectId.isValid(item.productId)) {
      const qty = Number(item.quantity || 1);
      await productsCollection.updateOne(
        { _id: new ObjectId(item.productId) },
        { $inc: { stock: -qty, soldCount: qty } },
      );
    }
  }

  await cart.deleteMany({ userEmail });
  return newOrder;
}

// Stripe Webhook (MUST be before express.json())
app.post(
  "/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    if (!stripe) {
      return res.status(500).send({ message: "STRIPE_SECRET_KEY is not set" });
    }

    let event;
    const sig = req.headers["stripe-signature"];

    if (!process.env.STRIPE_WEBHOOK_SECRET || !sig) {
      return res
        .status(400)
        .send({ message: "Webhook signature or secret missing." });
    }

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        sig,
        process.env.STRIPE_WEBHOOK_SECRET,
      );
    } catch (err) {
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event.type === "checkout.session.completed") {
      await saveStripePaidOrder(event.data.object);
    }

    res.json({ received: true });
  },
);

app.use(express.json());

const uri = process.env.MONGODB_URI;
const client = new MongoClient(uri);

let productsCollection;
let categories;
let cart;
let orders;
let usersCollection;
let favorites;
let reviews;

// Role verification middlewares (checks user role from MongoDB)
const verifyAdmin = async (req, res, next) => {
  const email = req.user?.email;
  const dbUser = await usersCollection.findOne({ email });

  if (!dbUser || dbUser.role !== "Admin" || dbUser.isBlocked === true) {
    return res.status(403).send({ message: "Forbidden: Admin access only" });
  }

  next();
};

const verifyManager = async (req, res, next) => {
  const email = req.user?.email;
  const dbUser = await usersCollection.findOne({ email });

  if (
    !dbUser ||
    dbUser.role !== "Store Manager" ||
    dbUser.isActive === false ||
    dbUser.isBlocked === true
  ) {
    return res
      .status(403)
      .send({ message: "Forbidden: Store Manager access only" });
  }

  next();
};

const verifyCustomer = async (req, res, next) => {
  const email = req.user?.email;
  const dbUser = await usersCollection.findOne({ email });

  if (
    !dbUser ||
    (dbUser.role !== "Customer" && dbUser.role !== "Normal User") ||
    dbUser.isBlocked === true
  ) {
    return res.status(403).send({ message: "Forbidden: Customer access only" });
  }

  next();
};

export async function connectToMongoDB() {
  try {
    await client.connect();
    const db = client.db(process.env.DB_NAME || "greenbasket");
    productsCollection = db.collection("products");
    categories = db.collection("categories");
    cart = db.collection("cart");
    orders = db.collection("orders");
    usersCollection = db.collection("user");
    favorites = db.collection("favorites");
    reviews = db.collection("reviews");
    // Prevent duplicate orders for the same Stripe transactionId (ignores null COD orders)
    await orders.createIndex(
      { transactionId: 1 },
      {
        unique: true,
        partialFilterExpression: { transactionId: { $type: "string" } },
      },
    );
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
app.post("/products", verifyToken, verifyManager, async (req, res) => {
  try {
    const product = {
      ...req.body,
      managerEmail: req.user.email,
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
app.patch("/products/:id", verifyToken, verifyManager, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid product ID." });
    }

    const updatedData = { ...req.body };
    delete updatedData._id;
    delete updatedData.managerEmail;
    delete updatedData.soldCount;
    delete updatedData.createdAt;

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
      { _id: new ObjectId(id), managerEmail: req.user.email },
      { $set: updatedData },
    );

    if (result.matchedCount === 0) {
      return res
        .status(404)
        .json({ error: "Product not found or access denied." });
    }

    res.json(result);
  } catch (error) {
    console.error("PATCH /products/:id error:", error);
    res.status(500).json({ error: "Failed to update product." });
  }
});

// DELETE /products/:id - Delete a product by ID
app.delete("/products/:id", verifyToken, verifyManager, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid product ID." });
    }

    const result = await productsCollection.deleteOne({
      _id: new ObjectId(id),
      managerEmail: req.user.email,
    });

    if (result.deletedCount === 0) {
      return res
        .status(404)
        .json({ error: "Product not found or access denied." });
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

// Cart endpoints (strictly scoped to req.user.email)
app.get("/cart", verifyToken, async (req, res) => {
  const result = await cart
    .find({ userEmail: req.user.email })
    .sort({ createdAt: -1 })
    .toArray();
  res.send(result);
});

app.post("/cart", verifyToken, verifyCustomer, async (req, res) => {
  const item = req.body;
  const qty = Math.max(1, Number(item.quantity || 1));

  const existing = await cart.findOne({
    userEmail: req.user.email,
    productId: item.productId,
  });

  if (existing) {
    const result = await cart.updateOne(
      { _id: existing._id, userEmail: req.user.email },
      { $inc: { quantity: qty } },
    );
    return res.send(result);
  }

  const result = await cart.insertOne({
    ...item,
    userEmail: req.user.email,
    price: Number(item.price),
    quantity: qty,
    createdAt: new Date(),
  });
  res.send(result);
});

app.patch("/cart/:id", verifyToken, verifyCustomer, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid cart item ID" });
  }
  const query = { _id: new ObjectId(id), userEmail: req.user.email };
  const updatedDoc = {
    $set: {
      quantity: Math.max(1, Number(req.body.quantity)),
    },
  };
  const result = await cart.updateOne(query, updatedDoc);
  if (result.matchedCount === 0) {
    return res.status(404).send({ message: "Cart item not found" });
  }
  res.send(result);
});

app.delete(
  "/cart/clear/:email",
  verifyToken,
  verifyCustomer,
  async (req, res) => {
    const result = await cart.deleteMany({ userEmail: req.user.email });
    res.send(result);
  },
);

app.delete("/cart/:id", verifyToken, verifyCustomer, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid cart item ID" });
  }
  const query = { _id: new ObjectId(id), userEmail: req.user.email };
  const result = await cart.deleteOne(query);
  res.send(result);
});

// Orders endpoints (strictly role & ownership scoped)
app.get("/orders", verifyToken, async (req, res) => {
  const { paymentStatus } = req.query;
  const dbUser = await usersCollection.findOne({ email: req.user.email });
  const query = {};

  if (dbUser?.role === "Admin") {
    // Admin can view all orders
  } else if (dbUser?.role === "Store Manager") {
    query["items.managerEmail"] = req.user.email;
  } else {
    query.customerEmail = req.user.email;
  }

  if (paymentStatus && paymentStatus !== "All") {
    query.paymentStatus = paymentStatus;
  }

  const result = await orders.find(query).sort({ createdAt: -1 }).toArray();
  res.send(result);
});

app.post("/orders", verifyToken, verifyCustomer, async (req, res) => {
  const orderData = req.body;
  const customerEmail = req.user.email;

  if (!Array.isArray(orderData.items) || orderData.items.length === 0) {
    return res.status(400).send({ message: "Order items are required" });
  }

  // Look up REAL product prices from MongoDB (never trust client total/status!)
  const verifiedItems = [];
  for (const item of orderData.items) {
    if (!item.productId || !ObjectId.isValid(item.productId)) {
      return res.status(400).send({ message: "Invalid product in order" });
    }
    const dbProduct = await productsCollection.findOne({
      _id: new ObjectId(item.productId),
    });
    if (!dbProduct) {
      return res
        .status(404)
        .send({ message: `Product not found: ${item.name || ""}` });
    }
    const qty = Math.max(1, Math.floor(Number(item.quantity || 1)));
    if (dbProduct.stock < qty) {
      return res
        .status(400)
        .send({ message: `Insufficient stock for ${dbProduct.name}` });
    }
    verifiedItems.push({
      productId: String(dbProduct._id),
      name: dbProduct.name,
      image: dbProduct.image,
      storeName: dbProduct.storeName,
      unit: dbProduct.unit,
      price: Number(dbProduct.discountPrice ?? dbProduct.price),
      quantity: qty,
      managerEmail: dbProduct.managerEmail || "",
    });
  }

  const subtotal = verifiedItems.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0,
  );
  const code = (orderData.couponCode || "").trim().toUpperCase();
  const couponDiscount =
    code === "FRESH10"
      ? Math.round(subtotal * 0.1)
      : code === "SAVE50"
        ? Math.min(50, subtotal)
        : 0;
  const deliveryCharge = subtotal >= 1000 ? 0 : 60;
  const totalAmount = Math.max(0, subtotal + deliveryCharge - couponDiscount);

  const newOrder = {
    orderNumber: `GB-${Date.now()}`,
    customerEmail,
    customerName: (orderData.customerName || "").trim() || "Customer",
    contactNumber: (orderData.contactNumber || "").trim(),
    deliveryAddress: (orderData.deliveryAddress || "").trim(),
    items: verifiedItems,
    subtotal,
    couponCode: couponDiscount > 0 ? code : null,
    couponDiscount,
    deliveryCharge,
    totalAmount,
    paymentMethod: "Cash on Delivery",
    paymentStatus: "Unpaid",
    transactionId: null,
    orderStatus: "pending",
    createdAt: new Date(),
  };

  const result = await orders.insertOne(newOrder);

  // Decrease stock and increase soldCount for each ordered product
  for (const item of newOrder.items) {
    const qty = Number(item.quantity || 1);
    await productsCollection.updateOne(
      { _id: new ObjectId(item.productId) },
      { $inc: { stock: -qty, soldCount: qty } },
    );
  }

  res.status(201).send({ insertedId: result.insertedId, ...newOrder });
});

app.patch(
  "/orders/:id/status",
  verifyToken,
  verifyManager,
  async (req, res) => {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid order ID" });
    }
    const query = {
      _id: new ObjectId(id),
      "items.managerEmail": req.user.email,
    };
    const updatedDoc = {
      $set: {
        orderStatus: req.body.orderStatus,
      },
    };
    const result = await orders.updateOne(query, updatedDoc);
    if (result.matchedCount === 0) {
      return res
        .status(404)
        .send({ message: "Order not found or access denied" });
    }
    res.send(result);
  },
);

app.patch(
  "/orders/:id/cancel",
  verifyToken,
  verifyCustomer,
  async (req, res) => {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid order ID" });
    }
    const query = {
      _id: new ObjectId(id),
      customerEmail: req.user.email,
      orderStatus: "pending",
    };
    const existingOrder = await orders.findOne(query);
    if (!existingOrder) {
      return res
        .status(400)
        .send({ message: "Only your own pending orders can be cancelled" });
    }
    const result = await orders.updateOne(query, {
      $set: { orderStatus: "cancelled" },
    });
    // Restore stock and decrease soldCount for cancelled items
    if (Array.isArray(existingOrder.items)) {
      for (const item of existingOrder.items) {
        if (item.productId && ObjectId.isValid(item.productId)) {
          const qty = Number(item.quantity || 1);
          await productsCollection.updateOne(
            { _id: new ObjectId(item.productId) },
            { $inc: { stock: qty, soldCount: -qty } },
          );
        }
      }
    }
    res.send(result);
  },
);

// Verify Stripe payment directly from Stripe servers & save order
app.post(
  "/orders/verify-stripe",
  verifyToken,
  verifyCustomer,
  async (req, res) => {
    if (!stripe) {
      return res
        .status(500)
        .send({ message: "STRIPE_SECRET_KEY is not set on server" });
    }

    const { sessionId } = req.body;
    if (!sessionId) {
      return res.status(400).send({ message: "sessionId is required" });
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);

    const sessionEmail =
      session?.metadata?.userEmail || session?.customer_details?.email;
    if (!sessionEmail || sessionEmail !== req.user.email) {
      return res
        .status(403)
        .send({ message: "Forbidden: This payment session does not belong to you" });
    }

    if (session?.status === "complete" && session.payment_status === "paid") {
      const order = await saveStripePaidOrder(session);
      return res.send({ verified: true, order });
    }

    return res.status(400).send({ message: "Payment not completed" });
  },
);

// Admin API endpoints
// GET /admin/stats - 8 live stats using simple MongoDB Aggregation
app.get("/admin/stats", verifyToken, verifyAdmin, async (req, res) => {
  // 1. Simple counts
  const totalCustomers = await usersCollection.countDocuments({
    role: { $in: ["Customer", "Normal User"] },
  });
  const totalManagers = await usersCollection.countDocuments({
    role: "Store Manager",
  });
  const totalProducts = await productsCollection.countDocuments();
  const totalOrders = await orders.countDocuments();
  const pendingOrders = await orders.countDocuments({ orderStatus: "pending" });
  const deliveredOrders = await orders.countDocuments({
    orderStatus: { $in: ["Delivered", "delivered", "completed"] },
  });

  // 2. Total unique stores using Aggregation
  // $group groups all products by storeName -> one row per store
  // $count counts how many unique stores there are
  const storeResult = await productsCollection
    .aggregate([{ $group: { _id: "$storeName" } }, { $count: "total" }])
    .toArray();
  const totalStores = storeResult[0]?.total || 0;

  // 3. Total revenue from Paid orders using Aggregation
  // $match picks only Paid orders
  // $group adds up totalAmount from those orders
  const revenueResult = await orders
    .aggregate([
      { $match: { paymentStatus: "Paid" } },
      { $group: { _id: null, total: { $sum: "$totalAmount" } } },
    ])
    .toArray();
  const totalRevenue = revenueResult[0]?.total || 0;

  res.send({
    totalCustomers,
    totalManagers,
    totalStores,
    totalProducts,
    totalOrders,
    pendingOrders,
    deliveredOrders,
    totalRevenue,
  });
});

// GET /admin/managers - Get all Store Managers
app.get("/admin/managers", verifyToken, verifyAdmin, async (req, res) => {
  const result = await usersCollection
    .find({ role: "Store Manager" })
    .sort({ createdAt: -1 })
    .toArray();
  res.send(result);
});

// PATCH /admin/managers/:id/status - Activate or Deactivate a Store Manager
app.patch(
  "/admin/managers/:id/status",
  verifyToken,
  verifyAdmin,
  async (req, res) => {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid manager ID" });
    }
    const query = { _id: new ObjectId(id) };
    const updatedDoc = {
      $set: {
        isActive: Boolean(req.body.isActive),
      },
    };
    const result = await usersCollection.updateOne(query, updatedDoc);
    res.send(result);
  },
);

// GET /admin/users - Get all users (Admin only)
app.get("/admin/users", verifyToken, verifyAdmin, async (req, res) => {
  const result = await usersCollection.find().sort({ createdAt: -1 }).toArray();
  res.send(result);
});

// PATCH /admin/users/:id/role - Change user role (Customer / Store Manager / Admin)
app.patch(
  "/admin/users/:id/role",
  verifyToken,
  verifyAdmin,
  async (req, res) => {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid user ID" });
    }
    const allowedRoles = ["Customer", "Store Manager", "Admin"];
    const nextRole = req.body.role;
    if (!allowedRoles.includes(nextRole)) {
      return res.status(400).send({ message: "Invalid role" });
    }
    const targetUser = await usersCollection.findOne({ _id: new ObjectId(id) });
    if (targetUser && targetUser.email === req.user.email && nextRole !== "Admin") {
      return res
        .status(400)
        .send({ message: "You cannot remove your own Admin role" });
    }
    const result = await usersCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { role: nextRole } },
    );
    res.send(result);
  },
);

// PATCH /admin/users/:id/block - Block or Unblock a user
app.patch(
  "/admin/users/:id/block",
  verifyToken,
  verifyAdmin,
  async (req, res) => {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid user ID" });
    }
    const targetUser = await usersCollection.findOne({ _id: new ObjectId(id) });
    if (targetUser && targetUser.email === req.user.email && req.body.isBlocked) {
      return res
        .status(400)
        .send({ message: "You cannot block your own account" });
    }
    const result = await usersCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { isBlocked: Boolean(req.body.isBlocked) } },
    );
    res.send(result);
  },
);

// Favorites / Wishlist endpoints (strictly scoped to req.user.email)
app.get("/favorites", verifyToken, async (req, res) => {
  const result = await favorites
    .find({ userEmail: req.user.email })
    .sort({ createdAt: -1 })
    .toArray();
  res.send(result);
});

app.post("/favorites", verifyToken, async (req, res) => {
  const item = req.body;
  const existing = await favorites.findOne({
    userEmail: req.user.email,
    productId: item.productId,
  });
  if (existing) {
    return res.send(existing);
  }
  const result = await favorites.insertOne({
    ...item,
    userEmail: req.user.email,
    createdAt: new Date(),
  });
  res.send(result);
});

app.delete("/favorites/:id", verifyToken, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid favorite ID" });
  }
  const result = await favorites.deleteOne({
    _id: new ObjectId(id),
    userEmail: req.user.email,
  });
  if (result.deletedCount === 0) {
    return res.status(404).send({ message: "Favorite item not found" });
  }
  res.send(result);
});

// Product Reviews & Ratings endpoints
app.get("/reviews/:productId", async (req, res) => {
  const { productId } = req.params;
  const result = await reviews
    .find({ productId })
    .sort({ createdAt: -1 })
    .toArray();
  res.send(result);
});

app.post("/reviews", verifyToken, async (req, res) => {
  const review = {
    productId: req.body.productId,
    userEmail: req.user?.email || req.body.userEmail,
    userName: req.body.userName || "Customer",
    userImage: req.body.userImage || "",
    rating: Math.min(5, Math.max(1, Number(req.body.rating || 5))),
    comment: (req.body.comment || "").trim(),
    createdAt: new Date(),
  };

  if (!review.productId || !review.comment) {
    return res
      .status(400)
      .send({ message: "productId and comment are required" });
  }

  const result = await reviews.insertOne(review);
  res.status(201).send({ insertedId: result.insertedId, ...review });
});

// AI Grocery Assistant (Google Gemini with Function Calling)
app.post("/ai/chat", async (req, res) => {
  try {
    const { message } = req.body;
    if (!message || !message.trim()) {
      return res.status(400).send({ message: "Message is required" });
    }

    const result = await askGroceryAI(message.trim(), productsCollection);
    res.send(result); // { reply, products }
  } catch (error) {
    console.error("AI Error:", error);
    res.status(500).send({ message: "AI is busy right now. Try again later." });
  }
});

await connectToMongoDB();

if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`GreenBasket server is running on port ${port}`);
  });
}

export default app;
