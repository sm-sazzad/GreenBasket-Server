<div align="center">

# ⚡ GreenBasket API Server

### Express.js • MongoDB • BetterAuth JWT • Stripe • Gemini AI

**Secure, modular backend REST API powering the GreenBasket smart grocery marketplace with role-based authorization, MongoDB aggregation analytics, Stripe webhooks, and AI Function Calling.**

<br />

[![Node.js](https://img.shields.io/badge/Node.js-Express_5-003B2F?style=for-the-badge&logo=nodedotjs&logoColor=A6E22E)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Driver_7-003B2F?style=for-the-badge&logo=mongodb&logoColor=A6E22E)](https://www.mongodb.com/)
[![JWT](https://img.shields.io/badge/JWT-jose_JWKS-003B2F?style=for-the-badge&logo=jsonwebtokens&logoColor=A6E22E)](https://github.com/panva/jose)
[![Stripe](https://img.shields.io/badge/Stripe-Webhooks-003B2F?style=for-the-badge&logo=stripe&logoColor=A6E22E)](https://stripe.com/)
[![Gemini AI](https://img.shields.io/badge/Gemini_AI-@google/genai-003B2F?style=for-the-badge&logo=googlegemini&logoColor=A6E22E)](https://ai.google.dev/)

<br />

[🚀 API Base URL](https://greenbasket-server-alpha.vercel.app/) &nbsp;•&nbsp; [🌐 Client URL](https://greenbasket-alpha.vercel.app/) &nbsp;•&nbsp; [💻 Client Repo](https://github.com/sm-sazzad/GreenBasket-Smart-Grocery-Marketplace-Delivery-System) &nbsp;•&nbsp; [🔌 Endpoints](#-api-endpoints) &nbsp;•&nbsp; [⚙️ Setup](#️-local-setup)

</div>

---

## 🏗️ Project Structure

```text
greenbasket-server/
├── index.js          # Express server, routes, MongoDB & role middlewares
├── verifyToken.js    # BetterAuth JWKS JWT verification middleware
├── aiAssistant.js    # Gemini AI Grocery Assistant (Function Calling)
├── package.json
└── .env              # Environment variables (never committed)
```

---

## ✨ Core Highlights

- **🔐 JWT + Role-Based Authorization:** Verifies Bearer tokens via BetterAuth JWKS (`verifyToken.js`), then checks live user roles in MongoDB (`verifyAdmin`, `verifyManager`, `verifyCustomer`).
- **📊 MongoDB Aggregation Analytics:** Powers `/stores` grouping and `/admin/stats` (unique stores count & total paid revenue).
- **💳 Stripe Verification & Webhooks:** Confirms paid sessions directly with Stripe (`POST /orders/verify-stripe` & `POST /webhook`) before saving orders, updating stock, and clearing carts.
- **🤖 Smart AI Assistant:** Uses **Google Gemini** Function Calling (`searchProducts` & `getStoreHighlights`) to understand Bengali, Banglish & English queries and return real database product cards.

---

## 🔌 API Endpoints

| Access | Method & Route | Description |
| :--- | :--- | :--- |
| **Public** | `GET /` | Health check |
| **Public** | `GET /products` | Search, filter (`category`, `storeName`, `featured`, `discount`), paginate |
| **Public** | `GET /products/:id` | Single product details |
| **Public** | `GET /categories` | All grocery categories |
| **Public** | `GET /stores` | Aggregated store list |
| **Public** | `GET /special-offers` | Discounted / special offer products |
| **Public** | `POST /ai/chat` | Gemini AI Grocery Assistant (`{ reply, products }`) |
| **Auth** | `GET /cart` | Get customer cart items |
| **Auth** | `GET /orders` | Get orders (filter by `customerEmail`, `managerEmail`, `paymentStatus`) |
| **Customer** | `POST /cart` • `PATCH /cart/:id` • `DELETE /cart/:id` • `DELETE /cart/clear/:email` | Full cart CRUD |
| **Customer** | `POST /orders` • `PATCH /orders/:id/cancel` • `POST /orders/verify-stripe` | Place COD order, cancel order & verify Stripe payment |
| **Manager** | `POST /products` • `PATCH /products/:id` • `DELETE /products/:id` | Manage store products |
| **Manager** | `PATCH /orders/:id/status` | Update order delivery status |
| **Admin** | `GET /admin/stats` | 8 live platform KPIs (MongoDB Aggregation) |
| **Admin** | `GET /admin/managers` • `PATCH /admin/managers/:id/status` | View & activate/deactivate Store Managers |
| **Admin** | `GET /admin/users` • `PATCH /admin/users/:id/role` • `PATCH /admin/users/:id/block` | View all users, change roles & block/unblock |
| **Auth** | `GET /favorites` • `POST /favorites` • `DELETE /favorites/:id` | User wishlist / favorites CRUD |
| **Public / Auth** | `GET /reviews/:productId` • `POST /reviews` | View & submit product reviews & ratings |
| **Stripe** | `POST /webhook` | Stripe payment webhook *(raw body + signature verified)* |

---

## 📦 NPM Packages

| Package | Purpose |
| :--- | :--- |
| `express` | REST API server framework |
| `mongodb` | Official MongoDB Node.js driver |
| `jose` | JWT signature verification via BetterAuth JWKS |
| `stripe` | Stripe Checkout verification & webhooks |
| `@google/genai` | Google Gemini AI SDK |
| `cors` | Cross-origin resource sharing |
| `dotenv` | Environment variable loading |

---

## ⚙️ Local Setup

```bash
# 1. Clone the repository
git clone https://github.com/sm-sazzad/GreenBasket-Server.git
cd GreenBasket-Server

# 2. Install dependencies
npm install

# 3. Start the server (watch mode)
npm run dev
```

<details>
<summary><b>🔑 Required Environment Variables (<code>.env</code>)</b></summary>

```env
PORT=5000
CLIENT_URL=http://localhost:3000
BETTER_AUTH_URL=http://localhost:3000
MONGODB_URI=
DB_NAME=greenbasket
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
GEMINI_API_KEY=
```

</details>

---

<div align="center">
  Built with 💚 for <b>GreenBasket</b>
</div>
