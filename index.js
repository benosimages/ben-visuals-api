const express = require("express");
const cors = require("cors");
const nodemailer = require("nodemailer");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

require("dotenv").config();

const app = express();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

app.use(cors({ origin: "*" }));
app.use(express.json());

const upload = multer({ dest: "uploads/" });

// In-memory order store (use a DB like Postgres/Supabase for production)
let orders = [];

// Email transporter
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: "benosimages@gmail.com",
    pass: process.env.GMAIL_APP_PASSWORD,
  },
});

// ─── STRIPE CHECKOUT ────────────────────────────────────────────────
app.post("/api/create-checkout", async (req, res) => {
  try {
    const { service, name, email, phone, address, notes, price } = req.body;

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: service === "upload"
                ? "Ben Visuals — Photo Enhancement"
                : "Ben Visuals — On-Site Shoot & Enhancement",
              description: service === "upload"
                ? "Professional AI enhancement of your uploaded photos. Delivered in 24-48 hours."
                : "On-site photography session + full professional enhancement. Colorado Springs.",
            },
            unit_amount: price * 100,
          },
          quantity: 1,
        },
      ],
      mode: "payment",
      customer_email: email,
      success_url: `${process.env.FRONTEND_URL}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.FRONTEND_URL}/order`,
      metadata: { service, name, email, phone, address, notes },
    });

    // Store order
    const order = {
      id: session.id,
      service,
      name,
      email,
      phone,
      address,
      notes,
      price,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    orders.push(order);

    // Send confirmation email to customer
    await transporter.sendMail({
      from: '"Ben Visuals" <benosimages@gmail.com>',
      to: email,
      subject: "Order Received — Ben Visuals",
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #0a0a0a; color: #fff; padding: 40px;">
          <h1 style="color: #c9a96e; font-size: 28px;">Ben Visuals</h1>
          <h2 style="font-weight: 400; margin-top: 24px;">Order Confirmed</h2>
          <p style="color: #888; line-height: 1.7;">Hi ${name},</p>
          <p style="color: #888; line-height: 1.7;">We've received your order for <strong style="color:#fff">${service === "upload" ? "Photo Enhancement" : "On-Site Shoot & Enhancement"}</strong> at <strong style="color:#c9a96e">$${price}</strong>.</p>
          ${service === "upload" ? `<p style="color: #888; line-height: 1.7;">Please reply to this email with your photos attached, or email them to <a href="mailto:benosimages@gmail.com" style="color:#c9a96e">benosimages@gmail.com</a> with your order reference.</p>` : `<p style="color: #888; line-height: 1.7;">We'll reach out within 24 hours to schedule your shoot at <strong style="color:#fff">${address || "your property"}</strong>.</p>`}
          <p style="color: #888; line-height: 1.7;">Your enhanced photos will be delivered within <strong style="color:#fff">24–48 hours</strong>.</p>
          <div style="background: #111; border: 1px solid #222; padding: 20px; margin: 32px 0;">
            <p style="color: #555; font-size: 12px; margin: 0 0 8px; text-transform: uppercase; letter-spacing: 2px;">Order Summary</p>
            <p style="margin: 4px 0; font-size: 15px;">Service: ${service === "upload" ? "Photo Enhancement" : "On-Site Shoot & Enhancement"}</p>
            <p style="margin: 4px 0; font-size: 15px;">Amount: $${price}</p>
            ${address ? `<p style="margin: 4px 0; font-size: 15px;">Property: ${address}</p>` : ""}
          </div>
          <p style="color: #555; font-size: 13px;">Questions? Reply to this email or contact benosimages@gmail.com</p>
          <p style="color: #333; font-size: 12px; margin-top: 40px;">Ben Visuals · Colorado Springs, CO</p>
        </div>
      `,
    });

    // Notify Ben
    await transporter.sendMail({
      from: '"Ben Visuals System" <benosimages@gmail.com>',
      to: "benosimages@gmail.com",
      subject: `🔥 New Order — ${name} — $${price}`,
      html: `
        <div style="font-family: Arial, sans-serif;">
          <h2>New Order Received!</h2>
          <p><strong>Name:</strong> ${name}</p>
          <p><strong>Email:</strong> ${email}</p>
          <p><strong>Phone:</strong> ${phone || "Not provided"}</p>
          <p><strong>Service:</strong> ${service === "upload" ? "Photo Upload Enhancement ($75)" : "On-Site Shoot ($275)"}</p>
          <p><strong>Property:</strong> ${address || "Not provided"}</p>
          <p><strong>Notes:</strong> ${notes || "None"}</p>
          <p><strong>Amount:</strong> $${price}</p>
          <p><strong>Status:</strong> Payment pending via Stripe</p>
          <hr/>
          <p>Log in to your <a href="https://dashboard.stripe.com">Stripe dashboard</a> to confirm payment.</p>
        </div>
      `,
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ─── STRIPE WEBHOOK ──────────────────────────────────────────────────
app.post("/api/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const sig = req.headers["stripe-signature"];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const order = orders.find(o => o.id === session.id);
    if (order) order.status = "paid";
  }

  res.json({ received: true });
});

// ─── ADMIN ───────────────────────────────────────────────────────────
app.get("/api/admin/orders", (req, res) => {
  if (req.headers["x-admin-key"] !== "benvisuals2025") {
    return res.status(401).json({ error: "Unauthorized" });
  }
  res.json({ orders });
});

// ─── COLD EMAIL CAMPAIGN ─────────────────────────────────────────────
app.post("/api/send-cold-email", async (req, res) => {
  if (req.headers["x-admin-key"] !== "benvisuals2025") {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { recipients, type } = req.body; // type: "airbnb" | "realtor"

  const subject = type === "airbnb"
    ? "Get More Bookings with Professional Property Photos"
    : "Professional Real Estate Photos — Fast Turnaround in Colorado Springs";

  const html = type === "airbnb" ? `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #c9a96e;">Stand Out on Airbnb</h2>
      <p>Hi there,</p>
      <p>I noticed your Airbnb listing and wanted to reach out — I'm Ben, a photo specialist based in Colorado Springs.</p>
      <p>Properties with professional-looking photos typically see <strong>32% more bookings</strong>. I help hosts like you get that edge quickly and affordably.</p>
      <p><strong>Here's how it works:</strong></p>
      <ul>
        <li>You take photos with your iPhone — or I come shoot your property</li>
        <li>I deliver professionally enhanced photos within 24–48 hours</li>
        <li>Starting at just $75</li>
      </ul>
      <p>No fancy equipment needed on your end. I handle everything.</p>
      <p>Interested? Just reply to this email or visit <a href="https://ben-visuals.vercel.app">ben-visuals.vercel.app</a> to get started.</p>
      <p>Best,<br/>Ben<br/>Ben Visuals · Colorado Springs<br/>benosimages@gmail.com</p>
    </div>
  ` : `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #c9a96e;">Professional Listing Photos — Fast & Affordable</h2>
      <p>Hi there,</p>
      <p>I'm Ben, a real estate photo specialist based in Colorado Springs. I help agents get professional-quality listing photos quickly — without the typical $300-500 photographer fee.</p>
      <p><strong>Homes with professional photos sell 73% faster.</strong> I make that accessible for every listing.</p>
      <p><strong>How it works:</strong></p>
      <ul>
        <li>Upload your existing photos and I enhance them professionally — <strong>$75</strong></li>
        <li>Or I come to the property, shoot, and deliver enhanced photos — <strong>$275</strong></li>
        <li>All photos delivered within 24–48 hours</li>
      </ul>
      <p>Would love to help with your next listing. Reply here or visit <a href="https://ben-visuals.vercel.app">ben-visuals.vercel.app</a>.</p>
      <p>Best,<br/>Ben<br/>Ben Visuals · Colorado Springs<br/>benosimages@gmail.com</p>
    </div>
  `;

  let sent = 0;
  for (const email of recipients) {
    try {
      await transporter.sendMail({
        from: '"Ben Visuals" <benosimages@gmail.com>',
        to: email,
        subject,
        html,
      });
      sent++;
      await new Promise(r => setTimeout(r, 500)); // rate limit
    } catch (e) {
      console.error(`Failed to send to ${email}:`, e.message);
    }
  }

  res.json({ sent, total: recipients.length });
});

// ─── HEALTH CHECK ────────────────────────────────────────────────────
app.get("/", (req, res) => res.json({ status: "Ben Visuals API running ✓" }));

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Ben Visuals server running on port ${PORT}`));
