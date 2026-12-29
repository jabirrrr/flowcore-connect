import mongoose from 'mongoose';
import app from '../src/app.js';

await mongoose.connect(process.env.MONGODB_URI);

export default app;
