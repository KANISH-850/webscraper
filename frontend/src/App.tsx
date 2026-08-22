import React from 'react';
import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Dashboard } from './pages/Dashboard';
import { Scrapers } from './pages/Scrapers';
import { ScraperDetail } from './pages/ScraperDetail';

function App() {
  return (
    <BrowserRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/scrapers" element={<Scrapers />} />
          <Route path="/scrapers/:id" element={<ScraperDetail />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}

export default App;
