import { supabase } from '../supabaseClient';

const ACTIVE_INSTITUTION_KEY = 'prepcbt_active_institution';

export const getActiveInstitution = () => {
  try {
    const raw = localStorage.getItem(ACTIVE_INSTITUTION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const setActiveInstitution = (inst) => {
  try {
    if (inst) {
      localStorage.setItem(ACTIVE_INSTITUTION_KEY, JSON.stringify(inst));
    } else {
      localStorage.removeItem(ACTIVE_INSTITUTION_KEY);
    }
  } catch {
    // Ignore storage errors
  }
};

export const fetchMyPlatformAdminStatus = async () => {
  try {
    const { data, error } = await supabase.rpc('is_platform_admin');
    if (error) return false;
    return Boolean(data);
  } catch {
    return false;
  }
};

export const fetchMyInstitutionMemberships = async () => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user?.id) return [];

    const { data, error } = await supabase
      .from('institution_memberships')
      .select('id, role, status, institution_id, institutions(id, name, code, status)')
      .eq('user_id', session.user.id)
      .eq('status', 'active');

    if (error || !Array.isArray(data)) return [];
    return data
      .filter((m) => m.institutions)
      .map((m) => ({
        membershipId: m.id,
        role: m.role,
        institutionId: m.institution_id,
        name: m.institutions.name,
        code: m.institutions.code,
        status: m.institutions.status
      }));
  } catch {
    return [];
  }
};

export const fetchAllInstitutionsForPlatform = async () => {
  try {
    const { data, error } = await supabase
      .from('institutions')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) return { success: false, error: error.message, institutions: [] };
    return { success: true, institutions: data || [] };
  } catch (err) {
    return { success: false, error: err?.message || 'Unable to load institutions.', institutions: [] };
  }
};

export const updateInstitutionStatus = async (institutionId, nextStatus) => {
  try {
    const { data, error } = await supabase
      .from('institutions')
      .update({ status: nextStatus, updated_at: new Date().toISOString() })
      .eq('id', institutionId)
      .select()
      .single();
    if (error) return { success: false, error: error.message };
    return { success: true, institution: data };
  } catch (err) {
    return { success: false, error: err?.message || 'Update failed.' };
  }
};

export const deleteInstitution = async (institutionId) => {
  try {
    const { error } = await supabase
      .from('institutions')
      .delete()
      .eq('id', institutionId);
    if (error) return { success: false, error: error.message };
    const current = getActiveInstitution();
    if (current?.institutionId === institutionId) {
      setActiveInstitution(null);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err?.message || 'Delete failed.' };
  }
};

export const registerNewInstitution = async ({ name, code, contactEmail }) => {
  try {
    const { data, error } = await supabase.rpc('register_institution', {
      p_name: name,
      p_code: code,
      p_contact_email: contactEmail
    });
    if (error) return { success: false, error: error.message };
    return { success: true, institution: data };
  } catch (err) {
    return { success: false, error: err?.message || 'Institution registration failed.' };
  }
};

export const assignInstitutionMemberByEmail = async ({ institutionId, email, role = 'owner' }) => {
  try {
    const { data, error } = await supabase.rpc('assign_institution_member_by_email', {
      p_institution_id: institutionId,
      p_email: email,
      p_role: role
    });
    if (error) return { success: false, error: error.message };
    return { success: true, member: data };
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to assign staff member.' };
  }
};

export const fetchInstitutionMembers = async (institutionId) => {
  try {
    const { data, error } = await supabase.rpc('get_institution_members', {
      p_institution_id: institutionId
    });
    if (error) return { success: false, error: error.message, members: [] };
    return { success: true, members: Array.isArray(data) ? data : [] };
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to load staff.', members: [] };
  }
};
