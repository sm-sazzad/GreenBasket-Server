import { createRemoteJWKSet, jwtVerify } from "jose";

const jwks = createRemoteJWKSet(
  new URL(
    `${process.env.BETTER_AUTH_URL || process.env.CLIENT_URL || "http://localhost:3000"}/api/auth/jwks`
  )
);

const verifyToken = async (req, res, next) => {
  const authToken = req.headers.authorization;

  if (!authToken) {
    return res.status(401).send({
      message: "Unauthorized",
    });
  }

  const [scheme, token] = authToken.split(" ");

  if (scheme !== "Bearer" || !token) {
    return res.status(401).send({
      message: "Unauthorized",
    });
  }

  try {
    const { payload } = await jwtVerify(token, jwks);
    req.user = payload;
    next();
  } catch (error) {
    return res.status(401).send({
      message: "Unauthorized",
    });
  }
};

export default verifyToken;
