import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { api } from '../../services/api';
import { Donation, DonationRequest } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { StatCard } from '../../components/common/StatCard';
import { StatusBadge } from '../../components/common/Badge';
import { DonationCard } from '../../components/donation/DonationCard';
import { RequestModal } from '../../components/donation/RequestModal';
import { DonationDetailsModal } from '../../components/donation/DonationDetailsModal';
import { Modal } from '../../components/common/Modal';
import { CardSkeleton } from '../../components/common/Skeleton';
import {
  Package,
  Clock,
  CheckCircle2,
  Search,
  ShieldCheck,
  ShieldAlert,
  Inbox,
  Truck,
  Building,
  MapPin,
  Sparkles,
  SlidersHorizontal,
} from 'lucide-react';

export const NgoDashboard: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { user } = useAuth();
  const toast = useToast();

  const [availableDonations, setAvailableDonations] = useState<Donation[]>([]);
  const [recommendedDonations, setRecommendedDonations] = useState<Donation[]>([]);
  const [prefsConfigured, setPrefsConfigured] = useState(false);
  const [myRequests, setMyRequests] = useState<DonationRequest[]>([]);
  const [loading, setLoading] = useState(true);

  // Match Preferences modal
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefAreas, setPrefAreas] = useState('');
  const [prefCategories, setPrefCategories] = useState<string[]>([]);
  const [prefMin, setPrefMin] = useState('');
  const [prefMax, setPrefMax] = useState('');
  const [prefsSaving, setPrefsSaving] = useState(false);

  const allPrefCategories = [
    'Cooked Meals',
    'Bakery & Bread',
    'Packaged & Canned',
    'Produce & Fruits',
    'Dairy & Eggs',
    'Beverages',
    'Other',
  ];

  // Tabs: 'browse' | 'requests'
  const [activeTab, setActiveTab] = useState<'browse' | 'requests'>('browse');

  // Filters for available donations
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');

  // Request & Details Modals
  const [selectedDonationForRequest, setSelectedDonationForRequest] = useState<Donation | null>(null);
  const [viewDetails, setViewDetails] = useState<Donation | null>(null);

  const isVerified = user?.ngoProfile?.verificationStatus === 'VERIFIED';

  const fetchData = async () => {
    try {
      setLoading(true);
      const [donationsRes, requestsRes, recRes] = await Promise.all([
        api.donations.getAvailable({
          search: search || undefined,
          category: selectedCategory !== 'ALL' ? selectedCategory : undefined,
        }).catch(() => ({ success: false, donations: [] })),
        api.requests.getMyNgoRequests().catch(() => ({ success: false, requests: [] })),
        api.donations.getRecommended(3).catch(() => ({
          success: false,
          recommendations: [],
          preferencesConfigured: false,
        })),
      ]);

      if (donationsRes.donations) setAvailableDonations(donationsRes.donations);
      if (requestsRes.requests) setMyRequests(requestsRes.requests);
      if (recRes.recommendations) {
        setRecommendedDonations(recRes.recommendations);
        setPrefsConfigured(Boolean(recRes.preferencesConfigured));
      }
    } catch (err) {
      console.error('Failed to load NGO dashboard:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [selectedCategory]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchData();
  };

  const openPreferencesModal = async () => {
    try {
      const res = await api.auth.getNgoPreferences();
      setPrefAreas(res.preferences.operationalAreas || '');
      setPrefCategories(res.preferences.preferredCategories || []);
      setPrefMin(res.preferences.typicalServingMin ? String(res.preferences.typicalServingMin) : '');
      setPrefMax(res.preferences.typicalServingMax ? String(res.preferences.typicalServingMax) : '');
    } catch {
      setPrefAreas(user?.ngoProfile?.operationalAreas || '');
    }
    setPrefsOpen(true);
  };

  const togglePrefCategory = (cat: string) => {
    setPrefCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    const minVal = prefMin.trim() ? Number(prefMin) : null;
    const maxVal = prefMax.trim() ? Number(prefMax) : null;
    if ((minVal !== null && (!Number.isInteger(minVal) || minVal < 1)) || (maxVal !== null && (!Number.isInteger(maxVal) || maxVal < 1))) {
      toast.error('Invalid Capacity', 'Enter whole numbers of 1 or more.');
      return;
    }
    if (minVal !== null && maxVal !== null && maxVal < minVal) {
      toast.error('Invalid Range', 'Maximum capacity must be at least the minimum.');
      return;
    }

    try {
      setPrefsSaving(true);
      await api.auth.updateNgoPreferences({
        operationalAreas: prefAreas.trim(),
        preferredCategories: prefCategories,
        typicalServingMin: minVal,
        typicalServingMax: maxVal,
      });
      toast.success('Preferences Saved', 'Your recommendations have been updated.');
      setPrefsOpen(false);
      await fetchData();
    } catch (err: any) {
      toast.error('Save Failed', err.message);
    } finally {
      setPrefsSaving(false);
    }
  };

  const approvedRequestsCount = myRequests.filter(
    (r) => r.status === 'APPROVED' || r.status === 'PICKUP_SCHEDULED'
  ).length;

  const completedCollectionsCount = myRequests.filter(
    (r) => r.status === 'COMPLETED' || r.status === 'COLLECTED'
  ).length;

  const categories = [
    'ALL',
    'Cooked Meals',
    'Bakery & Bread',
    'Produce & Fruits',
    'Packaged & Canned',
    'Dairy & Eggs',
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      {/* Welcome Banner */}
      <div className="bg-forest text-white rounded-2xl p-6 sm:p-8 shadow-soft flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 mb-1">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              NGO Dashboard
            </h1>
            {isVerified ? (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-mint text-forest flex items-center">
                <ShieldCheck className="w-3.5 h-3.5 mr-1 text-freshgreen" />
                Verified NGO
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-orange text-white flex items-center">
                <Clock className="w-3.5 h-3.5 mr-1" />
                Pending Verification
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-mint/80">
            {user?.organization || user?.name} • Reg No: {user?.ngoProfile?.registrationNumber || 'Pending'}
          </p>
        </div>

        <Link
          to="/available"
          className="inline-flex items-center px-5 py-3 rounded-xl font-bold text-xs sm:text-sm text-forest bg-white hover:bg-mint shadow-soft transition-all active:scale-95 shrink-0"
        >
          <Search className="w-4 h-4 mr-2 text-freshgreen" />
          Browse Available Listings
        </Link>
      </div>

      {/* Unverified Notice */}
      {!isVerified && (
        <div className="bg-[#FFF3E8] border border-[#FED7AA] rounded-2xl p-5 text-darktext flex items-start space-x-3.5">
          <ShieldAlert className="w-5 h-5 text-orange shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs sm:text-sm">
            <h3 className="font-bold text-orange">Verification Pending</h3>
            <p className="text-slate-600">
              Your NGO registration is awaiting administrator review. You can browse all food listings, but requesting food is locked until verified.
            </p>
          </div>
        </div>
      )}

      {/* 4 Stat Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Browse Available Food"
          value={availableDonations.length}
          icon={Package}
          color="forest"
          subtitle="Available for request"
        />
        <StatCard
          label="My Requests"
          value={myRequests.length}
          icon={Clock}
          color="orange"
          subtitle="Total requests submitted"
        />
        <StatCard
          label="Approved Requests"
          value={approvedRequestsCount}
          icon={Truck}
          color="fresh"
          subtitle="Ready for pickup"
        />
        <StatCard
          label="Completed Collections"
          value={completedCollectionsCount}
          icon={CheckCircle2}
          color="mint"
          subtitle="Successfully collected"
        />
      </div>

      {/* Recommended for You (deterministic matching — no Gemini required) */}
      <section className="bg-white rounded-2xl p-6 border border-surface-200 shadow-soft space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center space-x-2">
              <Sparkles className="w-5 h-5 text-freshgreen shrink-0" />
              <h2 className="text-lg font-extrabold text-forest">Recommended for you</h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {prefsConfigured
                ? 'Ranked by your service area, food preferences, capacity, and pickup urgency.'
                : 'Ranked by area, past requests, and pickup urgency — set your preferences for sharper matches.'}{' '}
              Works even if AI is unavailable.
            </p>
          </div>
          <button
            type="button"
            onClick={openPreferencesModal}
            className="inline-flex items-center justify-center px-3.5 py-2 rounded-xl text-xs font-bold border border-surface-200 text-forest hover:bg-mint/30 transition-colors shrink-0"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 mr-1.5" />
            Match Preferences
          </button>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
        ) : recommendedDonations.length === 0 ? (
          <div className="p-8 text-center rounded-2xl bg-surface-50 border border-surface-100 text-xs text-slate-500">
            No active recommendations right now. Check back when new surplus food is posted.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {recommendedDonations.map((donation) => (
              <DonationCard
                key={donation.id}
                donation={donation}
                isNgo={true}
                isVerifiedNgo={isVerified}
                matchScore={donation.matchScore}
                matchReason={donation.matchReason}
                onSelect={(d) => setViewDetails(d)}
                onRequest={(d) => setSelectedDonationForRequest(d)}
              />
            ))}
          </div>
        )}
      </section>

      {/* Tab Navigation */}
      <div className="bg-white rounded-2xl p-6 border border-surface-200 shadow-soft space-y-6">
        <div className="flex items-center space-x-2 border-b border-surface-100 pb-4">
          <button
            type="button"
            onClick={() => setActiveTab('browse')}
            className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center space-x-2 ${
              activeTab === 'browse'
                ? 'bg-forest text-mint shadow-xs'
                : 'text-darktext/70 hover:text-forest hover:bg-surface-50'
            }`}
          >
            <Package className="w-4 h-4" />
            <span>Browse Available Food ({availableDonations.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('requests')}
            className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center space-x-2 ${
              activeTab === 'requests'
                ? 'bg-forest text-mint shadow-xs'
                : 'text-darktext/70 hover:text-forest hover:bg-surface-50'
            }`}
          >
            <Inbox className="w-4 h-4" />
            <span>My Requests ({myRequests.length})</span>
          </button>
        </div>

        {/* Tab 1: Browse Available Food */}
        {activeTab === 'browse' && (
          <div className="space-y-6">
            {/* Search and Category Filters */}
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all ${
                      selectedCategory === cat
                        ? 'bg-forest text-mint'
                        : 'bg-surface-100 text-darktext/70 hover:bg-surface-200'
                    }`}
                  >
                    {cat === 'ALL' ? 'All Categories' : cat}
                  </button>
                ))}
              </div>

              <form onSubmit={handleSearchSubmit} className="flex gap-2 max-w-md">
                <input
                  type="text"
                  placeholder="Search food name..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-bold rounded-xl bg-forest text-mint hover:bg-darkgreen transition-all"
                >
                  Search
                </button>
              </form>
            </div>

            {/* Food Cards Grid */}
            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                <CardSkeleton />
                <CardSkeleton />
                <CardSkeleton />
              </div>
            ) : availableDonations.length === 0 ? (
              <div className="text-center py-12">
                <Package className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <h3 className="text-sm font-bold text-darktext">No food listings found</h3>
                <p className="text-xs text-slate-400 mt-1">Try another category or search term.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {availableDonations.map((donation) => (
                  <DonationCard
                    key={donation.id}
                    donation={donation}
                    isNgo={true}
                    isVerifiedNgo={isVerified}
                    onSelect={(d) => setViewDetails(d)}
                    onRequest={(d) => setSelectedDonationForRequest(d)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: My Requests */}
        {activeTab === 'requests' && (
          <div className="space-y-4">
            {myRequests.length === 0 ? (
              <div className="text-center py-12">
                <Inbox className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <h3 className="text-sm font-bold text-darktext">No requests submitted yet</h3>
                <p className="text-xs text-slate-400 mt-1">Browse available food above to submit a request.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {myRequests.map((req) => (
                  <div
                    key={req.id}
                    className="p-4 rounded-xl border border-surface-200 hover:border-surface-300 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center space-x-2">
                        <span className="font-bold text-darktext text-sm">{req.donation?.title}</span>
                        <StatusBadge status={req.status} size="sm" />
                      </div>
                      <p className="text-slate-600">
                        Donor: <strong>{req.donation?.donor?.organization || req.donation?.donor?.name}</strong> • Quantity: {req.requestedQuantity || req.donation?.quantity}
                      </p>
                      <p className="text-slate-500 flex items-center">
                        <MapPin className="w-3.5 h-3.5 mr-1 text-darkgreen" />
                        {req.donation?.pickupLocation}
                      </p>
                      {req.donorResponseNote && (
                        <p className="text-forest bg-mint/40 p-2 rounded-lg font-medium">
                          Note from Donor: {req.donorResponseNote}
                        </p>
                      )}
                    </div>

                    <div className="shrink-0 text-right">
                      <p className="text-[11px] text-slate-400">
                        Submitted: {new Date(req.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Claim Modal */}
      <RequestModal
        donation={selectedDonationForRequest}
        isOpen={!!selectedDonationForRequest}
        onClose={() => setSelectedDonationForRequest(null)}
        onSuccess={() => {
          setSelectedDonationForRequest(null);
          fetchData();
        }}
      />

      {/* Details Modal */}
      <DonationDetailsModal
        donation={viewDetails}
        onClose={() => setViewDetails(null)}
        canRequest={isVerified}
        onRequest={(d) => setSelectedDonationForRequest(d)}
      />

      {/* Match Preferences Modal */}
      <Modal
        isOpen={prefsOpen}
        onClose={() => setPrefsOpen(false)}
        title="Recommendation Preferences"
        subtitle="Help us prioritize the most useful food listings for your team (no AI required)."
      >
        <form onSubmit={handleSavePreferences} className="space-y-4 text-xs sm:text-sm">
          <div>
            <label htmlFor="pref-areas" className="block font-bold text-darktext mb-1">
              Operational Areas (comma-separated)
            </label>
            <input
              id="pref-areas"
              type="text"
              placeholder="e.g. Indiranagar, Koramangala, Jayanagar"
              value={prefAreas}
              onChange={(e) => setPrefAreas(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
            />
          </div>

          <div>
            <span className="block font-bold text-darktext mb-1.5">Preferred Food Categories</span>
            <div className="flex flex-wrap gap-2">
              {allPrefCategories.map((cat) => {
                const active = prefCategories.includes(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => togglePrefCategory(cat)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                      active
                        ? 'bg-forest text-mint border-forest'
                        : 'bg-surface-50 text-darktext border-surface-200 hover:bg-surface-100'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="pref-min" className="block font-bold text-darktext mb-1">
                Min Quantity / Servings
              </label>
              <input
                id="pref-min"
                type="number"
                min={1}
                placeholder="e.g. 10"
                value={prefMin}
                onChange={(e) => setPrefMin(e.target.value)}
                className="w-full px-3.5 py-2 text-xs sm:text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
              />
            </div>
            <div>
              <label htmlFor="pref-max" className="block font-bold text-darktext mb-1">
                Max Quantity / Servings
              </label>
              <input
                id="pref-max"
                type="number"
                min={1}
                placeholder="e.g. 100"
                value={prefMax}
                onChange={(e) => setPrefMax(e.target.value)}
                className="w-full px-3.5 py-2 text-xs sm:text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-surface-100">
            <button
              type="button"
              onClick={() => setPrefsOpen(false)}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-surface-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={prefsSaving}
              className="px-5 py-2 rounded-xl text-xs font-bold bg-forest text-mint hover:bg-darkgreen disabled:opacity-50"
            >
              {prefsSaving ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
