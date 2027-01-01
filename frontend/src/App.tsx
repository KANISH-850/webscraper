import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Dashboard } from './pages/Dashboard';
import { Scrapers } from './pages/Scrapers';
import { ScraperDetail } from './pages/ScraperDetail';
import { AutomationCenter } from './pages/AutomationCenter';

function App() {
  return (
    <BrowserRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/scrapers" element={<Scrapers />} />
          <Route path="/scrapers/:id" element={<ScraperDetail />} />
          <Route path="/automation" element={<AutomationCenter />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}

export default App;
