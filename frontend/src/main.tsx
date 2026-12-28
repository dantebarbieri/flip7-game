import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import App from './App';
import GalleryRoute from '@/routes/gallery';
import TableRoute from '@/routes/table';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route element={<App />}>
          <Route index element={<Navigate to="/gallery" replace />} />
          <Route path="gallery" element={<GalleryRoute />} />
          <Route path="gallery/table" element={<TableRoute />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
