import axios from 'axios';

export const api = axios.create({
  // Use Next.js rewrite proxy to avoid CORS/Network errors and enable Secure SameSite=Lax cookies
  baseURL: '/api',
  withCredentials: true, // Untuk mengirim cookie refreshToken
  timeout: 15000,
});
